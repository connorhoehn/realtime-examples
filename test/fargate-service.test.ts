import * as cdk from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import { createFargateService } from '../lib/fargate-service';
import { createTaskDefinition } from '../lib/task-definition';

/**
 * Phase 59-lite — destickify gateway on Fargate.
 *
 * These tests pin the two operational invariants that replaced ALB
 * stickiness:
 *
 *   1. The TargetGroup must NOT declare a stickiness cookie. Stickiness
 *      was belt-and-suspenders today (channel fanout already crosses
 *      nodes via Redis pub/sub), and keeping it would mask routing bugs.
 *
 *   2. The Fargate task definition MUST set
 *      WSG_PRESENCE_REGISTRY_ENABLED=true so the CRDT presence registry
 *      shadow-writes are warm — without this, presence lookups across
 *      pods would still depend on the local in-memory map.
 *
 * Manual verification required AFTER this commit:
 *   - CDK deploy the gateway stack (`cdk deploy WebsocketGatewayStack`)
 *     to actually update the running Fargate task definition + ALB
 *     target group. These tests only assert the synthesized template.
 */
function buildFargateTestStack(opts: { withCert: boolean }): cdk.Stack {
  if (opts.withCert) {
    // Test ARN — Certificate.fromCertificateArn doesn't validate, just imports
    process.env.ACM_CERTIFICATE_ARN =
      'arn:aws:acm:us-east-1:123456789012:certificate/00000000-0000-0000-0000-000000000000';
  } else {
    delete process.env.ACM_CERTIFICATE_ARN;
  }

  const app = new cdk.App();
  const stack = new cdk.Stack(app, 'TestGatewayStack', {
    env: { account: '123456789012', region: 'us-east-1' },
  });

  // VPC needs PRIVATE_ISOLATED subnets because the Fargate service is
  // placed in subnets of that type (see fargate-service.ts L92-94).
  const vpc = new ec2.Vpc(stack, 'TestVpc', {
    maxAzs: 2,
    subnetConfiguration: [
      { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
      { name: 'isolated', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
    ],
  });
  const cluster = new ecs.Cluster(stack, 'TestCluster', { vpc });
  const redisSg = new ec2.SecurityGroup(stack, 'RedisSg', { vpc });

  const taskDef = createTaskDefinition(stack, {
    redisEndpoint: 'redis.test.local',
    dynamodbTableName: 'crdt-snapshots',
    cognitoClientId: 'test-client-id',
    allowedOrigins: 'https://app.example.com',
  });

  createFargateService(stack, {
    vpc,
    cluster,
    taskDef,
    redisSecurityGroup: redisSg,
  });

  return stack;
}

describe('createFargateService — Phase 59-lite (destickified)', () => {
  afterAll(() => { delete process.env.ACM_CERTIFICATE_ARN; });

  test('HTTPS branch: TargetGroup has NO stickiness attributes', () => {
    const stack = buildFargateTestStack({ withCert: true });
    const template = Template.fromStack(stack);

    // Find every TargetGroup in the template. None of them should declare
    // a stickiness.enabled=true attribute. CDK only emits stickiness
    // TargetGroupAttributes when stickinessCookieDuration is set, so
    // absence-of-attribute is the assertion.
    const tgs = template.findResources('AWS::ElasticLoadBalancingV2::TargetGroup');
    expect(Object.keys(tgs).length).toBeGreaterThan(0);

    for (const [logicalId, tg] of Object.entries(tgs)) {
      const attrs: Array<{ Key: string; Value: string }> =
        (tg as any).Properties?.TargetGroupAttributes ?? [];
      const stickinessEnabled = attrs.find(a => a.Key === 'stickiness.enabled');
      expect(stickinessEnabled?.Value).not.toBe('true');
      // Also verify the cookie duration attr is absent (defense-in-depth).
      const cookieDur = attrs.find(a => a.Key === 'stickiness.lb_cookie.duration_seconds');
      expect(cookieDur).toBeUndefined();
      // Suppress unused-var warning
      void logicalId;
    }
  });

  // Package 17 (security review 2026-11-07): without a certificate the public
  // load balancer fell back to plain HTTP, so bearer tokens crossed the
  // internet over ws://. Synthesis now refuses.
  test('no ACM_CERTIFICATE_ARN: refuses to synth a public HTTP-only listener', () => {
    expect(() => buildFargateTestStack({ withCert: false })).toThrow(/ACM_CERTIFICATE_ARN/);
  });

  test('TargetGroup preserves deregistration delay (30s) — non-stickiness invariants survive', () => {
    const stack = buildFargateTestStack({ withCert: true });
    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
      TargetGroupAttributes: Match.arrayWith([
        Match.objectLike({
          Key: 'deregistration_delay.timeout_seconds',
          Value: '30',
        }),
      ]),
    });
  });

  test('Task definition env: WSG_PRESENCE_REGISTRY_ENABLED=true (default-on)', () => {
    const stack = buildFargateTestStack({ withCert: true });
    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::ECS::TaskDefinition', {
      ContainerDefinitions: Match.arrayWith([
        Match.objectLike({
          Environment: Match.arrayWith([
            Match.objectLike({
              Name: 'WSG_PRESENCE_REGISTRY_ENABLED',
              Value: 'true',
            }),
          ]),
        }),
      ]),
    });
  });

  // Package 17: the task never set NODE_ENV, so every NODE_ENV=production
  // guard in the gateway was off in the deployed service.
  test('Task definition env: NODE_ENV=production, SKIP_AUTH off, pinned client id, ALB hop trusted', () => {
    const template = Template.fromStack(buildFargateTestStack({ withCert: true }));
    const env = (Object.values(template.findResources('AWS::ECS::TaskDefinition'))[0] as any)
      .Properties.ContainerDefinitions[0].Environment as Array<{ Name: string; Value: string }>;
    const byName = Object.fromEntries(env.map((e) => [e.Name, e.Value]));
    expect(byName.NODE_ENV).toBe('production');
    expect(byName.SKIP_AUTH).toBe('false');
    expect(byName.INSECURE_DEV_MODE).toBeUndefined();
    expect(byName.COGNITO_CLIENT_ID).toBe('test-client-id');
    expect(byName.ALLOWED_ORIGINS).toBe('https://app.example.com');
    expect(byName.TRUSTED_PROXY_HOPS).toBe('1');
  });
});

describe('RedisService — dev-only guard (package 17)', () => {
  // The Redis task has no AUTH and no TLS; it is fit for a dev stack only.
  function build(devOnly?: boolean) {
    const { RedisService } = require('../lib/redis-service');
    const app = new cdk.App();
    const stack = new cdk.Stack(app, 'RedisTest', { env: { account: '123456789012', region: 'us-east-1' } });
    const vpc = new ec2.Vpc(stack, 'Vpc', {
      maxAzs: 2,
      subnetConfiguration: [{ name: 'isolated', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 }],
    });
    const cluster = new ecs.Cluster(stack, 'Cluster', { vpc });
    const { PrivateDnsNamespace } = require('aws-cdk-lib/aws-servicediscovery');
    const namespace = new PrivateDnsNamespace(stack, 'Ns', { name: 'ws.local', vpc });
    return new RedisService(stack, 'Redis', { vpc, cluster, namespace, ...(devOnly === undefined ? {} : { devOnly }) });
  }

  test('refuses to synth without an explicit dev-only acknowledgement', () => {
    expect(() => build()).toThrow(/dev only|no AUTH/i);
    expect(() => build(false)).toThrow(/dev only|no AUTH/i);
  });

  test('builds when the stack says it is a dev stack', () => {
    expect(() => build(true)).not.toThrow();
  });
});
