"use client";

import { useEffect, useRef, useState } from "react";
import { LoaderCircle, MessagesSquare, Send } from "lucide-react";
import { formatEasternDateTime } from "@/lib/utils/eastern-date";
import { useAuth } from "@/lib/contexts/auth-context";
import type { CallRequestChatMessage } from "@/lib/types";
import { postCallRequestMessageAction } from "@/app/actions/call-requests";
import { primeNotificationPermission } from "@/lib/utils/notification-sound";

/**
 * Per-request chat panel shared by the Sales (Request Calls) and Resume
 * (Calls) pages. Messages live as a JSON array on the call_request document;
 * each is tagged with the sender's team ("sales" / "resume" / "system") so the
 * same thread renders both sides. This component is read-write when
 * `canPost` is true, read-only otherwise.
 */
export function CallRequestChat({
  requestId,
  messages,
  canPost = true,
  onPosted,
}: {
  requestId: string;
  messages: CallRequestChatMessage[];
  canPost?: boolean;
  onPosted?: (message: CallRequestChatMessage) => void;
}) {
  const { user } = useAuth();
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = async () => {
    const text = body.trim();
    if (!text || sending) return;
    try {
      setSending(true);
      setError(null);
      // Sending is a user gesture — prime OS notification permission so the
      // other side's replies can pop for this user too.
      primeNotificationPermission();
      const message = await postCallRequestMessageAction({ requestId, body: text });
      setBody("");
      onPosted?.(message);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to send message");
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      aria-label="Call chat"
      className="call-chat @container mx-auto w-full max-w-4xl overflow-hidden rounded-[20px] border border-border bg-card text-left text-foreground shadow-sm"
    >
      <header className="flex items-center gap-2 border-b border-border px-4 py-3">
        <MessagesSquare aria-hidden className="size-4 text-[var(--chat-accent)]" />
        <h3 className="text-sm font-semibold text-foreground">Call chat</h3>
        <span className="ml-auto text-xs text-muted-foreground">Eastern time</span>
      </header>
      <div
        ref={scrollRef}
        role="log"
        aria-label="Messages and status changes"
        tabIndex={0}
        className="flex max-h-80 flex-col gap-3 overflow-y-auto overscroll-contain bg-muted/50 p-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @md:p-5"
      >
        {!messages.length && (
          <span className="py-5 text-center text-sm text-muted-foreground">No messages yet.</span>
        )}
        {messages.map((m) => {
          const timestamp = (
            <time dateTime={m.createdAt} className="text-[11px] font-normal leading-4 text-muted-foreground">
              {formatEasternDateTime(m.createdAt)}
            </time>
          );
          if (m.team === "system") {
            return (
              <div key={m.id} className="flex shrink-0 items-center justify-center gap-3">
                <span className="hidden h-px flex-1 bg-border @md:block" />
                <div className="flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-xs">
                  <span className="font-medium text-foreground [overflow-wrap:anywhere]">{m.body}</span>
                  {timestamp}
                </div>
                <span className="hidden h-px flex-1 bg-border @md:block" />
              </div>
            );
          }
          const mine = m.senderId === user?.$id;
          return (
            <article
              key={m.id}
              className={`max-w-[95%] shrink-0 rounded-[16px] border px-3.5 py-2.5 [overflow-wrap:anywhere] @md:max-w-[82%] @2xl:max-w-[72%] ${
                mine ? "call-chat-mine self-end rounded-br-[4px]" : "self-start rounded-bl-[4px] border-border bg-card"
              }`}
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-xs font-semibold text-foreground">{m.senderName}</span>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  m.team === "resume"
                    ? "bg-indigo-100 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200"
                    : "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                }`}>
                  {m.team === "resume" ? "Resume" : "Sales"}
                </span>
                <span className="ml-auto leading-none">{timestamp}</span>
              </div>
              <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-foreground">{m.body}</p>
            </article>
          );
        })}
      </div>

      {canPost && (
        <div className="border-t border-border p-2.5 @md:p-3">
          {error && <div role="alert" className="mb-2 text-sm text-red-700 dark:text-red-300">{error}</div>}
          <div className="flex items-end gap-2 rounded-[16px] border border-[var(--hairline)] bg-card p-1.5 focus-within:border-[var(--chat-accent)] focus-within:ring-2 focus-within:ring-[var(--chat-focus)]">
            <textarea
              aria-label="Write a message"
              value={body}
              rows={1}
              onChange={(event) => setBody(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send();
                }
              }}
              className="max-h-32 min-h-10 min-w-0 flex-1 resize-none rounded-lg border-0 bg-transparent px-2 py-2.5 text-sm leading-5 text-foreground placeholder:text-muted-foreground focus:shadow-none focus:outline-none [field-sizing:content]"
              placeholder="Write a message…"
              disabled={sending}
            />
            <button
              type="button"
              className="call-chat-send inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-[11px] px-3 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed @md:px-4"
              onClick={send}
              aria-label={sending ? "Sending…" : "Send"}
              disabled={sending || !body.trim()}
            >
              {sending ? <LoaderCircle aria-hidden className="size-4 animate-spin" /> : <Send aria-hidden className="size-4" />}
              <span className="hidden @xs:inline">{sending ? "Sending…" : "Send"}</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
