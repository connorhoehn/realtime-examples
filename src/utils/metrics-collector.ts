// utils/metrics-collector.ts

import { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import * as os from 'os';
import { METRICS_FLUSH_INTERVAL_MS } from '../config/constants';

interface LatencyBuckets {
    '0-10': number;
    '10-50': number;
    '50-100': number;
    '100-500': number;
    '500+': number;
}

interface CustomMetric {
    MetricName: string;
    Value: number;
    Unit: string;
    Timestamp: Date;
    Dimensions: Array<{ Name: string; Value: string }>;
}

/**
 * MetricsCollector - Collects and emits metrics to AWS CloudWatch
 *
 * Tracks:
 * - activeConnections: Current number of WebSocket connections
 * - messagesPerSecond: Rate of message processing
 * - p95Latency: 95th percentile message processing latency
 *
 * Emits metrics to CloudWatch every 60 seconds via flush() method.
 */
class MetricsCollector {
    logger: any;
    cloudWatchClient: CloudWatchClient;
    activeConnections: number;
    messageCount: number;
    customMetrics: CustomMetric[];
    latencyBuckets: LatencyBuckets;
    namespace: string;
    nodeId: string;
    flushIntervalSeconds: number;
    consecutiveFlushFailures: number;
    lastEmittedValues: {
        activeConnections: number | null;
        messagesPerSecond: number | null;
        p95Latency: number | null;
    };
    lastEmissionTime: number | null;

    constructor(logger: any) {
        this.logger = logger;

        // Initialize CloudWatch client
        this.cloudWatchClient = new CloudWatchClient({
            region: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1'
        });

        // Metric state
        this.activeConnections = 0;
        this.messageCount = 0;

        // Custom metrics for alarms (connection failures, authorization denials)
        this.customMetrics = [];

        // Latency histogram buckets (in milliseconds)
        // Buckets: 0-10ms, 10-50ms, 50-100ms, 100-500ms, 500ms+
        this.latencyBuckets = {
            '0-10': 0,
            '10-50': 0,
            '50-100': 0,
            '100-500': 0,
            '500+': 0
        };

        // Configuration
        this.namespace = 'WebSocketGateway';
        this.nodeId = process.env.NODE_ID || os.hostname();
        this.flushIntervalSeconds = METRICS_FLUSH_INTERVAL_MS / 1000;

        // Track consecutive flush failures for health monitoring
        this.consecutiveFlushFailures = 0;

        // Track last emission time for cost optimization
        this.lastEmittedValues = {
            activeConnections: null,
            messagesPerSecond: null,
            p95Latency: null
        };
        this.lastEmissionTime = null;
    }

    /**
     * Record a connection change (connect: +1, disconnect: -1)
     * @param {number} delta - Change in connection count
     */
    recordConnection(delta: number): void {
        this.activeConnections = Math.max(0, this.activeConnections + delta);
    }

    /**
     * Record a message with its processing latency
     * @param {number} latencyMs - Message processing latency in milliseconds
     */
    recordMessage(latencyMs: number): void {
        this.messageCount++;

        // Update histogram buckets for P95 calculation
        if (latencyMs < 10) {
            this.latencyBuckets['0-10']++;
        } else if (latencyMs < 50) {
            this.latencyBuckets['10-50']++;
        } else if (latencyMs < 100) {
            this.latencyBuckets['50-100']++;
        } else if (latencyMs < 500) {
            this.latencyBuckets['100-500']++;
        } else {
            this.latencyBuckets['500+']++;
        }
    }

    /**
     * Calculate P95 latency from histogram buckets
     * @returns {number} P95 latency in milliseconds
     */
    calculateP95Latency(): number {
        const totalMessages = Object.values(this.latencyBuckets).reduce((sum, count) => sum + count, 0);

        if (totalMessages === 0) {
            return 0;
        }

        const p95Index = Math.ceil(totalMessages * 0.95);
        let accumulatedCount = 0;

        // Iterate through buckets to find P95
        const bucketRanges: Array<{ name: keyof LatencyBuckets; max: number }> = [
            { name: '0-10', max: 10 },
            { name: '10-50', max: 50 },
            { name: '50-100', max: 100 },
            { name: '100-500', max: 500 },
            { name: '500+', max: 500 }
        ];

        for (const bucket of bucketRanges) {
            accumulatedCount += this.latencyBuckets[bucket.name];
            if (accumulatedCount >= p95Index) {
                // P95 falls in this bucket - return the bucket's max value as approximation
                return bucket.max;
            }
        }

        return 500; // Default to max if somehow we didn't find it
    }

    /**
     * Record a custom metric for CloudWatch alarms
     * @param {string} metricName - Name of the metric (e.g., ConnectionFailures, AuthorizationDenials)
     * @param {number} value - Metric value
     * @param {string} unit - CloudWatch unit (default: Count)
     */
    recordMetric(metricName: string, value: number, unit: string = 'Count'): void {
        this.customMetrics.push({
            MetricName: metricName,
            Value: value,
            Unit: unit,
            Timestamp: new Date(),
            Dimensions: [
                {
                    Name: 'ServiceName',
                    Value: 'websocket-gateway'
                }
            ]
        });
    }

    /**
     * Record an error by code, mapping to the appropriate CloudWatch metric
     * @param {string} errorCode - Error code from ErrorCodes
     */
    recordError(errorCode: string): void {
        // Map error codes to metric names
        const metricNameMap: Record<string, string> = {
            'AUTHZ_': 'AuthorizationDenials',
            'INVALID_': 'ValidationErrors',
            'RATE_LIMIT_': 'RateLimitExceeded',
            'SERVICE_': 'ServiceErrors',
        };

        let metricName = 'UnknownErrors';
        for (const [prefix, name] of Object.entries(metricNameMap)) {
            if (errorCode.startsWith(prefix)) {
                metricName = name;
                break;
            }
        }

        this.recordMetric(metricName, 1);
    }

    /**
     * Record a reconnection attempt
     */
    recordReconnectionAttempt(): void {
        this.recordMetric('ReconnectionAttempts', 1);
    }

    /**
     * Record a successful reconnection with session age
     * @param {number} sessionAgeMs - Age of the session in milliseconds
     */
    recordReconnectionSuccess(sessionAgeMs: number): void {
        this.recordMetric('ReconnectionSuccesses', 1);
        this.recordMetric('SessionAgeOnReconnect', sessionAgeMs, 'Milliseconds');
    }

    /**
     * Record a failed reconnection
     * @param {string} reason - Reason for failure (e.g., 'expired', 'invalid')
     */
    recordReconnectionFailure(reason: string): void {
        this.recordMetric('ReconnectionFailures', 1);
    }

    /**
     * Check if metrics flushing is healthy
     * Returns false if 3 or more consecutive flush failures have occurred
     * @returns {boolean} true if metrics are flushing successfully
     */
    isHealthy(): boolean {
        return this.consecutiveFlushFailures < 3;
    }

    /**
     * Get current metrics summary
     * @returns {Object} Current metrics
     */
    getMetricsSummary(): Record<string, any> {
        return {
            activeConnections: this.activeConnections,
            messageCount: this.messageCount,
            p95Latency: this.calculateP95Latency(),
            nodeId: this.nodeId,
            metricsHealthy: this.isHealthy(),
            consecutiveFlushFailures: this.consecutiveFlushFailures
        };
    }

    /**
     * Flush metrics to CloudWatch
     * Sends batched metrics and resets per-interval counters
     */
    async flush(): Promise<void> {
        try {
            const summary = this.getMetricsSummary();

            // Calculate messages per second (messageCount / 60 seconds)
            const messagesPerSecond = this.messageCount / this.flushIntervalSeconds;

            // Build metric data array
            const metricData: any[] = [];

            // Common dimensions for all metrics
            const dimensions = [
                {
                    Name: 'NodeId',
                    Value: this.nodeId
                }
            ];

            // Add activeConnections metric
            metricData.push({
                MetricName: 'activeConnections',
                Value: summary.activeConnections,
                Unit: 'Count',
                Timestamp: new Date(),
                Dimensions: dimensions,
                StorageResolution: 60 // Standard resolution
            });

            // Add messagesPerSecond metric
            metricData.push({
                MetricName: 'messagesPerSecond',
                Value: messagesPerSecond,
                Unit: 'Count/Second',
                Timestamp: new Date(),
                Dimensions: dimensions,
                StorageResolution: 60
            });

            // Add p95Latency metric
            metricData.push({
                MetricName: 'p95Latency',
                Value: summary.p95Latency,
                Unit: 'Milliseconds',
                Timestamp: new Date(),
                Dimensions: dimensions,
                StorageResolution: 60
            });

            // Add custom metrics (connection failures, authorization denials)
            for (const customMetric of this.customMetrics) {
                metricData.push({
                    MetricName: customMetric.MetricName,
                    Value: customMetric.Value,
                    Unit: customMetric.Unit,
                    Timestamp: customMetric.Timestamp,
                    Dimensions: customMetric.Dimensions,
                    StorageResolution: 60
                });
            }

            // Send metrics to CloudWatch (batched), unless disabled via env var
            const METRICS_ENABLED = process.env.METRICS_ENABLED !== 'false';
            if (METRICS_ENABLED) {
                const command = new PutMetricDataCommand({
                    Namespace: this.namespace,
                    MetricData: metricData
                });

                await this.cloudWatchClient.send(command);

                this.logger.debug('Metrics sent to CloudWatch', JSON.stringify(summary));
            } else {
                this.logger.debug('CloudWatch emission disabled (METRICS_ENABLED=false)', JSON.stringify(summary));
            }

            // Reset per-interval counters after successful flush
            this.messageCount = 0;
            this.customMetrics = [];

            // Reset latency histogram for next interval
            for (const bucket in this.latencyBuckets) {
                (this.latencyBuckets as any)[bucket] = 0;
            }

            // Update last emission tracking
            this.lastEmittedValues = {
                activeConnections: summary.activeConnections,
                messagesPerSecond: messagesPerSecond,
                p95Latency: summary.p95Latency
            };
            this.lastEmissionTime = Date.now();

            // Reset consecutive failure counter on success
            this.consecutiveFlushFailures = 0;

        } catch (error: any) {
            // Fail open - log error but don't throw
            // This ensures metrics failures don't break the application
            this.consecutiveFlushFailures++;
            this.logger.error('Failed to send metrics to CloudWatch', {
                error: error.message,
                consecutiveFlushFailures: this.consecutiveFlushFailures,
                metricsHealthy: this.isHealthy()
            });
        }
    }
}

export = MetricsCollector;
