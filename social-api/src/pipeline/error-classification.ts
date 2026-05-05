export type ErrorCategory =
  | 'NetworkError'
  | 'TimeoutError'
  | 'ValidationError'
  | 'LLMError'
  | 'RegistryConflict'
  | 'UnknownError';

export function classifyPipelineError(message: string, stack?: string): ErrorCategory {
  const lowerMsg = message.toLowerCase();
  const lowerStack = (stack || '').toLowerCase();
  const combined = lowerMsg + ' ' + lowerStack;

  if (
    combined.includes('econnrefused') ||
    combined.includes('enotfound') ||
    combined.includes('network') ||
    combined.includes('fetch failed') ||
    combined.includes('socket hang up')
  ) {
    return 'NetworkError';
  }

  if (
    combined.includes('conflict') ||
    combined.includes('lock') ||
    combined.includes('lease') ||
    combined.includes('registry') ||
    combined.includes('version mismatch')
  ) {
    return 'RegistryConflict';
  }

  if (
    combined.includes('timeout') ||
    combined.includes('timed out') ||
    combined.includes('etimedout')
  ) {
    return 'TimeoutError';
  }

  if (
    combined.includes('rate limit') ||
    combined.includes('rate_limit') ||
    combined.includes('model_error') ||
    combined.includes('anthropic') ||
    combined.includes('bedrock') ||
    combined.includes('overloaded') ||
    combined.includes('quota exceeded')
  ) {
    return 'LLMError';
  }

  if (
    combined.includes('validation') ||
    combined.includes('required field') ||
    combined.includes('invalid') ||
    combined.includes('schema') ||
    combined.includes('type mismatch')
  ) {
    return 'ValidationError';
  }

  return 'UnknownError';
}
