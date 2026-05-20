import * as redis from 'redis';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const log = require('../utils/structured-logger') as any;

/**
 * Lambda Message Review Handler for AWS IVS Chat
 *
 * Invoked by IVS Chat for every message before delivery.
 */

// Simple profanity check (expand as needed)
const BANNED_KEYWORDS = ['spam', 'profanity-example']; // Add actual keywords in production

let redisClient: ReturnType<typeof redis.createClient> | null = null;

/**
 * Get or create Redis client (singleton pattern for Lambda container reuse)
 */
async function getRedisClient(): Promise<ReturnType<typeof redis.createClient>> {
  if (!redisClient) {
    redisClient = redis.createClient({
      socket: {
        host: process.env.REDIS_ENDPOINT,
        port: parseInt(process.env.REDIS_PORT || '6379'),
      },
    });

    await redisClient.connect();
  }
  return redisClient;
}

/**
 * Check if content contains banned keywords
 */
function checkForProfanity(content: string): boolean {
  const lowerContent = content.toLowerCase();
  return BANNED_KEYWORDS.some((keyword) => lowerContent.includes(keyword));
}

interface IvsReviewEvent {
  Content: string;
  MessageId: string;
  Sender: { UserId: string };
  RoomArn: string;
  Attributes?: Record<string, string>;
}

interface ReviewResult {
  ReviewResult: 'ALLOW' | 'DENY';
  Content: string;
  Attributes: Record<string, string> | undefined;
}

/**
 * Lambda handler for IVS Chat message review
 */
export const handler = async (event: IvsReviewEvent): Promise<ReviewResult> => {
  log.info({ event }, 'Message review event');

  const { Content, MessageId, Sender, Attributes } = event;

  try {
    // Moderation check
    if (checkForProfanity(Content)) {
      log.info({ messageId: MessageId }, 'Message denied for profanity');
      return {
        ReviewResult: 'DENY',
        Content,
        Attributes: {
          ...Attributes,
          Reason: 'Message contains inappropriate content',
        },
      };
    }

    // Message approved - forward to WebSocket clients via Redis pub/sub
    const channel = Attributes?.channel || 'general';
    const redisChannel = `websocket:route:${channel}`;

    const message = {
      type: 'chat',
      action: 'message',
      message: {
        id: MessageId,
        clientId: Attributes?.clientId || Sender.UserId,
        message: Content,
        timestamp: new Date().toISOString(),
      },
    };

    const client = await getRedisClient();
    await client.publish(redisChannel, JSON.stringify(message));

    log.info({ messageId: MessageId, redisChannel }, 'Message approved and forwarded');

    return {
      ReviewResult: 'ALLOW',
      Content,
      Attributes,
    };
  } catch (error: any) {
    log.error({ err: error }, 'Error in message review handler');

    // Fail-open: allow message if error occurs
    return {
      ReviewResult: 'ALLOW',
      Content,
      Attributes,
    };
  }
};

// Test helper to reset Redis client singleton
export const _resetClient = (): void => {
  redisClient = null;
};
