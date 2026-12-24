import { useEffect, useRef } from 'react'

function MessageList({ messages }) {
  const listRef = useRef(null)
  const shouldFollowRef = useRef(true)

  useEffect(() => {
    const list = listRef.current
    if (list && shouldFollowRef.current) list.scrollTop = list.scrollHeight
  }, [messages])

  const handleScroll = (event) => {
    const list = event.currentTarget
    shouldFollowRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 80
  }

  return (
    <div
      ref={listRef}
      onScroll={handleScroll}
      tabIndex={0}
      aria-label="Conversation messages"
      className="min-h-0 flex flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 py-6"
    >
      {messages.map((message) => (
        <div
          key={message.id}
          className={`flex ${
            message.sender === 'user' ? 'justify-end' : 'justify-start'
          }`}
        >
          <div
            className={`max-w-[760px] rounded-2xl px-4 py-3 text-[15px] leading-6 ${
              message.sender === 'user'
                ? 'bg-[var(--user-message-bg)] text-[var(--user-message-color)]'
                : 'bg-[var(--assistant-message-bg)] text-[var(--body-color)]'
            }`}
          >
            {message.text && <p>{message.text}</p>}
            {message.sources?.length > 0 && (
              <ul
                aria-label="Web search sources"
                className={`flex flex-col gap-1 text-sm ${
                  message.text ? 'mt-3' : ''
                }`}
              >
                {message.sources.map((source, index) => (
                  <li key={source.url}>
                    <a
                      href={source.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[var(--muted-color)] underline decoration-current/40 underline-offset-2 hover:text-[var(--body-color)]"
                    >
                      [{index + 1}] {source.title || source.url}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {message.attachments?.length > 0 && (
              <ul
                aria-label="Message attachments"
                className={`flex flex-wrap gap-2 ${
                  message.text ? 'mt-2' : ''
                }`}
              >
                {message.attachments.map((attachment) => (
                  <li
                    key={`${attachment.name}-${attachment.size}`}
                    className="flex items-center gap-2 rounded-lg border border-current/15 bg-black/5 px-2.5 py-1.5 text-xs"
                  >
                    <span aria-hidden="true">📎</span>
                    <span className="max-w-[200px] truncate">
                      {attachment.name}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

export default MessageList
