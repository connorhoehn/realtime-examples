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

  test('HTTP-only branch: TargetGroup has NO stickiness attributes', () => {
    const stack = buildFargateTestStack({ withCert: false });
    const template = Template.fromStack(stack);

    const tgs = template.findResources('AWS::ElasticLoadBalancingV2::TargetGroup');
    expect(Object.keys(tgs).length).toBeGreaterThan(0);

    for (const tg of Object.values(tgs)) {
      const attrs: Array<{ Key: string; Value: string }> =
        (tg as any).Properties?.TargetGroupAttributes ?? [];
      const stickinessEnabled = attrs.find(a => a.Key === 'stickiness.enabled');
      expect(stickinessEnabled?.Value).not.toBe('true');
    }
  });

  test('TargetGroup preserves deregistration delay (30s) — non-stickiness invariants survive', () => {
    const stack = buildFargateTestStack({ withCert: false });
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
    const stack = buildFargateTestStack({ withCert: false });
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
});
