export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface ConversationTurn {
  user: string;
  assistant: string;
}

const MAX_MESSAGE_CHARS = 6_000;

export class ConversationMemory {
  private turns: ConversationTurn[] = [];

  constructor(private readonly maxTurns = 5) {
    if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 20) {
      throw new Error('maxTurns must be an integer between 1 and 20');
    }
  }

  messages(): ConversationMessage[] {
    return this.turns.flatMap((turn) => [
      { role: 'user' as const, content: turn.user },
      { role: 'assistant' as const, content: turn.assistant },
    ]);
  }

  commit(user: string, assistant: string): void {
    const normalizedUser = normalizeMessage(user);
    const normalizedAssistant = normalizeMessage(assistant);
    if (!normalizedUser || !normalizedAssistant) return;
    this.turns = [
      ...this.turns,
      { user: normalizedUser, assistant: normalizedAssistant },
    ].slice(-this.maxTurns);
  }

  commitCompleted(user: string, assistant: string, signal?: AbortSignal): boolean {
    if (signal?.aborted) return false;
    this.commit(user, assistant);
    return true;
  }

  clear(): void {
    this.turns = [];
  }

  resetIfPersonaChanged(previousPersona: string, nextPersona: string): boolean {
    if (previousPersona === nextPersona) return false;
    this.clear();
    return true;
  }
}

function normalizeMessage(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE_CHARS);
}
