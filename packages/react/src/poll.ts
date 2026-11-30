import type { ChatTransport, UIMessage, UIMessageChunk } from 'ai'

/** What the polling transport needs from the provider. */
export interface PollOptions<M extends UIMessage> {
  endpoint: string
  fetch: () => typeof fetch
  headers: () => Promise<Record<string, string>>
  /** The request body for a new message (the same one the streaming transport sends). */
  body: (messages: M[]) => Record<string, unknown>
  /** Every response, so the provider can pick up the thread id. */
  seen: (res: Response) => void
  threadId: () => string | undefined
  /** How long one poll may wait on the server for more. Default 20 s (under most hosts' 30 s limit). */
  waitMs?: number
}

/**
 * Send a request that a Stop may cut short before the server has answered. Stopping rejects at once (an AbortError,
 * as fetch would), but the request itself goes on: a long-run server starts the reply as soon as it has the message,
 * and goes on with it when the request is dropped, so the panel would never learn which reply to stop. When the late
 * answer comes, `late` gets it, to stop that reply and read or close its body. Once answered, Stop aborts it as usual.
 */
export function early(send: (init: { signal: AbortSignal }) => Promise<Response>, signal: AbortSignal | undefined, late: (res: Response) => void, answered: (res: Response) => void = () => {}): Promise<Response> {
  if (!signal) return send({ signal: new AbortController().signal }).then((res) => { answered(res); return res })
  const inner = new AbortController()
  return new Promise<Response>((resolve, reject) => {
    const stopped = () => reject(new DOMException('The request was stopped.', 'AbortError'))
    if (signal.aborted) stopped()
    else signal.addEventListener('abort', stopped, { once: true })
    send({ signal: inner.signal }).then((res) => {
      signal.removeEventListener('abort', stopped)
      if (signal.aborted) { late(res); return }
      signal.addEventListener('abort', () => inner.abort(), { once: true })
      answered(res)
      resolve(res)
    }, (e) => { signal.removeEventListener('abort', stopped); reject(e) })
  })
}

const sentence = async (res: Response) => (await res.text().catch(() => '')) || `The request failed (${res.status}).`

/**
 * The long-poll transport, for hosts that hold back streamed responses (Firebase Hosting, some proxies): the message
 * is sent with a plain request that answers at once with the run's id, and the reply is read in batches with
 * GET …/runs/:id/poll, each a short request that answers as soon as there is more. Needs long runs on the server.
 */
export function pollTransport<M extends UIMessage>(o: PollOptions<M>): ChatTransport<M> {
  const base = () => o.endpoint.replace(/\/$/, '')

  function read(runId: string, signal?: AbortSignal): ReadableStream<UIMessageChunk> {
    return new ReadableStream<UIMessageChunk>({
      async start(c) {
        let attempt: number | undefined
        let after = -1
        try {
          while (!signal?.aborted) {
            const q = new URLSearchParams({ after: String(after), wait: String(o.waitMs ?? 20_000), ...(attempt !== undefined ? { attempt: String(attempt) } : {}) })
            const res = await o.fetch()(`${base()}/runs/${runId}/poll?${q}`, { headers: await o.headers(), signal })
            if (!res.ok) throw new Error(await sentence(res))
            const b = (await res.json()) as { attempt: number; events: { seq: number; chunks: UIMessageChunk[] }[]; done: boolean; reset?: boolean }
            // Picked up again by another server: the panel drops what it has and reads the reply afresh.
            if (b.reset) { c.enqueue({ type: 'data-resumed', data: {}, transient: true } as UIMessageChunk); break }
            // Answered, so the server is there and the reply is still going (a long tool, a wait in the queue).
            c.enqueue({ type: 'data-alive', data: {}, transient: true } as UIMessageChunk)
            if (attempt !== b.attempt) { attempt = b.attempt; after = -1 }
            for (const e of b.events) { for (const chunk of e.chunks) c.enqueue(chunk); after = e.seq }
            if (b.done) break
          }
          c.close()
        } catch (e) {
          if (signal?.aborted) c.close()
          else c.error(e)
        }
      },
    })
  }

  return {
    async sendMessages({ messages, abortSignal, trigger, messageId }) {
      const headers = { 'content-type': 'application/json', ...(await o.headers()) }
      const body = JSON.stringify({ ...o.body(messages), ...(trigger === 'regenerate-message' || messageId ? { again: true } : {}), transport: 'poll' })
      const res = await early((i) => o.fetch()(`${base()}/chat`, { method: 'POST', headers, body, ...i }), abortSignal, (late) => {
        // Stopped before the server answered: stop the reply it started.
        o.seen(late)
        void late.json().then(async ({ runId }: { runId?: string }) => {
          if (runId) await o.fetch()(`${base()}/runs/${runId}/stop`, { method: 'POST', headers: await o.headers() })
        }).catch(() => {})
      })
      o.seen(res)
      if (!res.ok) throw new Error(await sentence(res))
      const { runId } = (await res.json()) as { runId: string }
      return read(runId, abortSignal)
    },
    async reconnectToStream() {
      const id = o.threadId()
      if (!id) return null
      const res = await o.fetch()(`${base()}/threads/${id}`, { headers: await o.headers() })
      if (!res.ok) return null
      const { running } = (await res.json()) as { running?: string }
      return running ? read(running) : null
    },
  }
}
