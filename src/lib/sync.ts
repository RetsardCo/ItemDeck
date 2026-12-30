import { PresentationSession } from '../domain/types';

const CHANNEL_NAME = 'quizdeck-presenter-sync-v1';
const STORAGE_FALLBACK_KEY = 'quizdeck-presenter-sync-msg-v1';

export interface ReviewDisplayState {
  reviewMode: 'one_by_one' | 'all';
  orderMode: 'presentation' | 'original';
  reviewIndex: number;
}

export const DEFAULT_REVIEW_DISPLAY_STATE: ReviewDisplayState = {
  reviewMode: 'one_by_one',
  orderMode: 'presentation',
  reviewIndex: 0,
};

export type SyncMessage =
  | {
      type: 'STATE_UPDATE';
      session: PresentationSession;
      review?: ReviewDisplayState;
      senderId: string;
      msgId: string;
      timestamp: number;
    }
  | {
      type: 'REQUEST_STATE';
      sessionId: string;
      senderId: string;
      msgId: string;
      timestamp: number;
    }
  | {
      type: 'HEARTBEAT';
      sessionId: string;
      senderId: string;
      role: 'host' | 'display';
      msgId: string;
      timestamp: number;
    }
  | {
      type: 'SESSION_ENDED';
      sessionId: string;
      senderId: string;
      msgId: string;
      timestamp: number;
    };

export type SyncTransport = 'broadcast_channel' | 'storage_event' | 'none';

export function isBroadcastChannelSupported(): boolean {
  return typeof BroadcastChannel !== 'undefined';
}

export function isSameOriginSyncSupported(): boolean {
  return isBroadcastChannelSupported() || typeof window !== 'undefined';
}

function createMsgId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Same-origin local browser synchronization between Presenter tab and Display tab.
 * Uses BroadcastChannel as primary low-latency transport, with automatic localStorage
 * storage-event fallback when BroadcastChannel is unavailable. Never sends data over a network.
 */
export class PresenterSyncChannel {
  private channel: BroadcastChannel | null = null;
  private storageListener: ((event: StorageEvent) => void) | null = null;
  private readonly senderId: string;
  private readonly seenMsgIds = new Set<string>();
  public readonly transport: SyncTransport;

  constructor(onMessage: (msg: SyncMessage) => void) {
    this.senderId = `win-${Math.random().toString(36).slice(2, 10)}`;

    const dispatch = (data: SyncMessage | null | undefined) => {
      if (!data || data.senderId === this.senderId) return;
      if (data.msgId) {
        if (this.seenMsgIds.has(data.msgId)) return;
        this.seenMsgIds.add(data.msgId);
        if (this.seenMsgIds.size > 200) {
          const oldest = this.seenMsgIds.values().next().value;
          if (oldest) this.seenMsgIds.delete(oldest);
        }
      }
      onMessage(data);
    };

    if (isBroadcastChannelSupported()) {
      try {
        this.channel = new BroadcastChannel(CHANNEL_NAME);
        this.channel.onmessage = (event: MessageEvent<SyncMessage>) => {
          dispatch(event.data);
        };
        this.transport = 'broadcast_channel';
        return;
      } catch {
        this.channel = null;
      }
    }

    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      this.storageListener = (event: StorageEvent) => {
        if (event.key !== STORAGE_FALLBACK_KEY || !event.newValue) return;
        try {
          const parsed = JSON.parse(event.newValue) as SyncMessage;
          dispatch(parsed);
        } catch {
          // Ignore malformed storage payload
        }
      };
      window.addEventListener('storage', this.storageListener);
      this.transport = 'storage_event';
    } else {
      this.transport = 'none';
    }
  }

  public get supported(): boolean {
    return this.transport !== 'none';
  }

  private post(message: SyncMessage): void {
    if (this.channel) {
      try {
        this.channel.postMessage(message);
        return;
      } catch {
        // Fall through to storage fallback if channel closed unexpectedly
      }
    }
    if (this.transport === 'storage_event' && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_FALLBACK_KEY, JSON.stringify(message));
      } catch {
        // Ignore storage quota errors during fallback sync
      }
    }
  }

  public broadcastState(
    session: PresentationSession,
    review?: ReviewDisplayState,
  ): void {
    this.post({
      type: 'STATE_UPDATE',
      session,
      review,
      senderId: this.senderId,
      msgId: createMsgId(),
      timestamp: Date.now(),
    });
  }

  public requestState(sessionId: string): void {
    this.post({
      type: 'REQUEST_STATE',
      sessionId,
      senderId: this.senderId,
      msgId: createMsgId(),
      timestamp: Date.now(),
    });
  }

  public sendHeartbeat(sessionId: string, role: 'host' | 'display'): void {
    this.post({
      type: 'HEARTBEAT',
      sessionId,
      senderId: this.senderId,
      role,
      msgId: createMsgId(),
      timestamp: Date.now(),
    });
  }

  public broadcastEnded(sessionId: string): void {
    this.post({
      type: 'SESSION_ENDED',
      sessionId,
      senderId: this.senderId,
      msgId: createMsgId(),
      timestamp: Date.now(),
    });
  }

  public close(): void {
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    if (this.storageListener && typeof window !== 'undefined') {
      window.removeEventListener('storage', this.storageListener);
      this.storageListener = null;
    }
  }
}
