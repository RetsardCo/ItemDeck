import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Maximize2, Minimize2, PauseCircle, WifiOff } from 'lucide-react';
import { resolveQuestionDisplayOptions } from '../domain/quiz';
import { getStudentSlideView, StudentSlideView } from '../domain/session';
import { PresentationSession, PresentationTheme } from '../domain/types';
import { loadActiveSession } from '../lib/storage';
import {
  DEFAULT_REVIEW_DISPLAY_STATE,
  PresenterSyncChannel,
  ReviewDisplayState,
} from '../lib/sync';
import { StudentSlide } from './StudentSlide';

interface LinkedDisplayViewProps {
  sessionId: string;
}

const PAUSE_THEME_BG: Record<PresentationTheme, string> = {
  dark: 'bg-[#0B1120] text-slate-100',
  light: 'bg-white text-slate-950',
  high_contrast: 'bg-black text-white',
};

export const LinkedDisplayView: React.FC<LinkedDisplayViewProps> = ({ sessionId }) => {
  const [session, setSession] = useState<PresentationSession | null>(null);
  const [reviewState, setReviewState] = useState<ReviewDisplayState>(
    DEFAULT_REVIEW_DISPLAY_STATE,
  );
  const [connected, setConnected] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const lastHostPingRef = useRef<number>(0);
  const connectedRef = useRef<boolean>(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    loadActiveSession().then((res) => {
      if (active && res.ok && res.data && res.data.id === sessionId) {
        setSession(res.data);
      }
    });

    const sync = new PresenterSyncChannel((msg) => {
      if (msg.type === 'STATE_UPDATE' && msg.session.id === sessionId) {
        setSession(msg.session);
        if (msg.review) {
          setReviewState(msg.review);
        }
        setConnected(true);
        connectedRef.current = true;
        setSessionEnded(false);
        lastHostPingRef.current = Date.now();
      } else if (
        msg.type === 'HEARTBEAT' &&
        msg.sessionId === sessionId &&
        msg.role === 'host'
      ) {
        setConnected(true);
        connectedRef.current = true;
        lastHostPingRef.current = Date.now();
      } else if (msg.type === 'SESSION_ENDED' && msg.sessionId === sessionId) {
        setSessionEnded(true);
      }
    });

    sync.requestState(sessionId);
    sync.sendHeartbeat(sessionId, 'display');

    const interval = window.setInterval(() => {
      sync.sendHeartbeat(sessionId, 'display');
      if (!connectedRef.current) {
        // Retry state request until host tab responds (eliminates tab startup race)
        sync.requestState(sessionId);
      } else if (
        lastHostPingRef.current > 0 &&
        Date.now() - lastHostPingRef.current > 6500
      ) {
        setConnected(false);
        connectedRef.current = false;
      }
    }, 2000);

    return () => {
      active = false;
      window.clearInterval(interval);
      sync.close();
    };
  }, [sessionId]);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await (containerRef.current || document.documentElement).requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be blocked in restricted iframes
    }
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        void toggleFullscreen();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [toggleFullscreen]);

  // Build ordered review items when session is in Answer Review
  const reviewItems = useMemo(() => {
    if (!session || session.status !== 'answer_review') return [];
    const qMap = new Map(session.quiz_snapshot.questions.map((q) => [q.id, q]));

    if (reviewState.orderMode === 'presentation') {
      return session.question_order
        .map((qId, pos) => {
          const q = qMap.get(qId);
          if (!q) return null;
          return {
            question: q,
            presentationNumber: pos + 1,
            originalNumber:
              q.original_number ?? session.quiz_snapshot.questions.indexOf(q) + 1,
            resolvedOptions: resolveQuestionDisplayOptions(q, session.option_orders[q.id]),
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);
    }

    return session.quiz_snapshot.questions.map((q, origIdx) => {
      const presIdx = session.question_order.indexOf(q.id);
      return {
        question: q,
        presentationNumber: presIdx >= 0 ? presIdx + 1 : origIdx + 1,
        originalNumber: q.original_number ?? origIdx + 1,
        resolvedOptions: resolveQuestionDisplayOptions(q, undefined),
      };
    });
  }, [session, reviewState.orderMode]);

  const activeReviewSlide: StudentSlideView | null = useMemo(() => {
    if (!session || session.status !== 'answer_review' || reviewItems.length === 0) {
      return null;
    }
    const idx = Math.max(0, Math.min(reviewItems.length - 1, reviewState.reviewIndex));
    const item = reviewItems[idx];
    return {
      questionId: item.question.id,
      presentationNumber: idx + 1,
      totalQuestions: reviewItems.length,
      originalNumber: item.originalNumber,
      section: item.question.section,
      text: item.question.text,
      isRevealed: true,
      explanation: item.question.explanation,
      options: item.resolvedOptions.map((opt) => ({
        id: opt.option.id,
        displayLetter: opt.displayLetter,
        text: opt.option.text,
        isMarkedCorrect: opt.isCorrect,
      })),
    };
  }, [session, reviewItems, reviewState.reviewIndex]);

  if (sessionEnded) {
    return (
      <div
        data-testid="display-ended"
        className="flex min-h-screen flex-col items-center justify-center bg-[#0B1120] px-6 text-center text-slate-100"
      >
        <h1 className="text-3xl font-bold">Presentation Ended</h1>
        <p className="mt-3 max-w-md text-slate-400">
          The presenter has closed this session. You may close this display tab.
        </p>
      </div>
    );
  }

  if (!session) {
    return (
      <div
        data-testid="display-waiting"
        className="flex min-h-screen flex-col items-center justify-center bg-[#0B1120] px-6 text-center text-slate-100"
      >
        <WifiOff className="h-10 w-10 text-slate-400" aria-hidden="true" />
        <h1 className="mt-4 text-2xl font-bold">Waiting for Presenter Window</h1>
        <p className="mt-2 max-w-md text-sm text-slate-400 leading-relaxed">
          Keep the main ItemDeck presenter tab open in this same browser profile to synchronize
          slides automatically.
        </p>
      </div>
    );
  }

  const slideView =
    session.status === 'answer_review' ? activeReviewSlide : getStudentSlideView(session);

  const isReviewAll =
    session.status === 'answer_review' && reviewState.reviewMode === 'all';

  return (
    <div
      ref={containerRef}
      data-testid="linked-display-root"
      data-connected={connected ? 'true' : 'false'}
      data-status={session.status}
      className="relative flex h-screen w-screen flex-col overflow-hidden bg-[#0B1120]"
    >
      {!connected && (
        <div
          role="status"
          className="flex items-center justify-center gap-2 bg-amber-900 px-4 py-1.5 text-xs font-medium text-amber-100 shrink-0"
        >
          <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Presenter tab disconnected — displaying last synchronized slide</span>
        </div>
      )}

      <div className="relative flex-1 min-h-0">
        {session.status === 'paused' ? (
          <div
            data-testid="display-paused"
            className={`flex h-full flex-col items-center justify-center px-6 text-center ${
              PAUSE_THEME_BG[session.settings.theme]
            }`}
          >
            <PauseCircle className="h-14 w-14 opacity-60" aria-hidden="true" />
            <h1 className="mt-4 text-4xl font-bold tracking-tight">Presentation Paused</h1>
            <p className="mt-3 text-lg opacity-70">{session.quiz_snapshot.title}</p>
          </div>
        ) : isReviewAll ? (
          <div
            data-testid="display-review-all"
            className={`h-full overflow-y-auto px-8 py-8 sm:px-14 ${
              session.settings.theme === 'light'
                ? 'bg-white text-slate-950'
                : session.settings.theme === 'high_contrast'
                  ? 'bg-black text-white'
                  : 'bg-[#0B1120] text-slate-100'
            }`}
          >
            <div className="mx-auto max-w-5xl space-y-6">
              <header className="border-b border-current/15 pb-4">
                <h1 className="text-2xl sm:text-3xl font-bold">
                  Answer Key — {session.quiz_snapshot.title}
                </h1>
                <p className="mt-1 text-sm opacity-75 tabular-nums">
                  {reviewItems.length} questions ·{' '}
                  {reviewState.orderMode === 'presentation'
                    ? 'Presentation order'
                    : 'Original quiz order'}
                </p>
              </header>

              <div className="space-y-4">
                {reviewItems.map((item, idx) => {
                  const correctOpt = item.resolvedOptions.find((o) => o.isCorrect);
                  return (
                    <article
                      key={item.question.id}
                      className={`rounded-xl border p-5 space-y-2.5 ${
                        session.settings.theme === 'light'
                          ? 'border-slate-200 bg-slate-50'
                          : session.settings.theme === 'high_contrast'
                            ? 'border-white border-2 bg-black'
                            : 'border-slate-700/80 bg-[#131C31]'
                      }`}
                    >
                      <p className="font-mono text-xs font-semibold opacity-70 tabular-nums">
                        #{idx + 1} · Original Q{item.originalNumber}
                        {item.question.section ? ` · ${item.question.section}` : ''}
                      </p>
                      <h2 className="text-lg sm:text-xl font-bold leading-snug whitespace-pre-wrap">
                        {item.question.text}
                      </h2>
                      {correctOpt && (
                        <div
                          className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-base font-semibold ${
                            session.settings.theme === 'high_contrast'
                              ? 'border-yellow-400 bg-yellow-400 text-black'
                              : session.settings.theme === 'light'
                                ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                                : 'border-emerald-400 bg-emerald-950/80 text-emerald-100'
                          }`}
                        >
                          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>
                            {correctOpt.displayLetter}. {correctOpt.option.text}
                          </span>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          </div>
        ) : slideView ? (
          <StudentSlide
            quizTitle={
              session.status === 'answer_review'
                ? `Answer Review · ${session.quiz_snapshot.title}`
                : session.quiz_snapshot.title
            }
            slide={slideView}
            settings={session.settings}
            timerRemainingSeconds={
              session.status === 'answer_review' ? null : session.timer_remaining_seconds
            }
            timerExpired={session.status === 'answer_review' ? false : session.timer_expired}
          />
        ) : null}

        {/* Subtle bottom-right fullscreen button so it never overlaps slide header/progress/timer */}
        <button
          type="button"
          onClick={toggleFullscreen}
          aria-label={isFullscreen ? 'Exit fullscreen (F)' : 'Enter fullscreen (F)'}
          title={isFullscreen ? 'Exit fullscreen (F)' : 'Enter fullscreen (F)'}
          className="fixed bottom-4 right-4 z-20 rounded-lg border border-slate-500/40 bg-slate-900/75 p-2.5 text-slate-200 opacity-40 hover:opacity-100 focus-visible:opacity-100 transition-opacity min-h-[40px] min-w-[40px] flex items-center justify-center"
        >
          {isFullscreen ? (
            <Minimize2 className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Maximize2 className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
};
