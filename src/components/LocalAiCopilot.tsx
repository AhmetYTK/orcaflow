import React, { useEffect, useRef, useState } from 'react';
import { Bot, Send, Sparkles } from 'lucide-react';
import { askLocalCopilot, CopilotContext, CopilotMessage } from '../engine/localCopilot';

interface Props {
  context: CopilotContext;
  ollamaAvailable: boolean;
  ollamaModel?: string;
}

const QUICK_PROMPTS = [
  'Neden destek açtın/kapattın?',
  'Hızlı modda akış yeter mi?',
  'OrcaSlicer vs Bambu Studio farkı?',
  'Köşelerde iz/titreşim oluyor',
  'API olmadan nasıl çalışıyor?',
];

function renderRichText(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={idx}
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: '0.9em',
            padding: '1px 5px',
            borderRadius: 5,
            background: 'color-mix(in oklab, var(--text-primary) 10%, transparent)',
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const LocalAiCopilot: React.FC<Props> = ({ context, ollamaAvailable, ollamaModel }) => {
  const [messages, setMessages] = useState<CopilotMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: `Merhaba! Ben OrcaFlow Yerel Yapay Zeka Asistanıyım. ${context.printer.brand} ${context.printer.model} için seçili modeli ve baskı fiziğini tamamen çevrimdışı analiz ediyorum. İstediğiniz soruyu sorabilirsiniz.`,
      engineTag: ollamaAvailable ? `Yerel Ollama (${ollamaModel})` : 'Yerel Nöral-Fizik Motoru · 0 ₺',
      timestamp: Date.now(),
    },
  ]);
  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const sendQuestion = async (text: string) => {
    const clean = text.trim();
    if (!clean || thinking) return;

    const userMsg: CopilotMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: clean,
      timestamp: Date.now(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setThinking(true);

    try {
      const result = await askLocalCopilot(clean, context, ollamaAvailable);
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: result.text,
          engineTag: result.engineTag,
          timestamp: Date.now(),
        },
      ]);
    } finally {
      setThinking(false);
    }
  };

  return (
    <section className="apple-card copilot-card" aria-label="Yerel Yapay Zeka Asistanı">
      <div className="viewer-header" style={{ padding: '14px 18px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div className="brand-icon" style={{ width: 32, height: 32, borderRadius: 9 }}>
            <Bot size={16} />
          </div>
          <div>
            <div style={{ fontWeight: 650, fontSize: 15 }}>Yerel Baskı Asistanı</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
              {ollamaAvailable
                ? `Ücretsiz Yerel Ollama (${ollamaModel}) + Fizik Motoru`
                : 'Gömülü Çevrimdışı AI · Sıfır API Maliyeti'}
            </div>
          </div>
        </div>
        <span className="apple-pill purple">
          <Sparkles size={12} aria-hidden="true" />
          0 ₺ Yerel
        </span>
      </div>

      <div className="copilot-messages" ref={scrollRef}>
        {messages.map((msg) => (
          <div key={msg.id} className={`chat-bubble ${msg.role}`}>
            <div>{renderRichText(msg.text)}</div>
            {msg.engineTag && <span className="chat-engine-tag">{msg.engineTag}</span>}
          </div>
        ))}
        {thinking && (
          <div className="chat-bubble assistant" style={{ opacity: 0.7 }}>
            Yerel model hesaplıyor...
          </div>
        )}
      </div>

      <div className="copilot-prompts">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            className="prompt-chip"
            onClick={() => sendQuestion(q)}
          >
            {q}
          </button>
        ))}
      </div>

      <form
        className="copilot-input-row"
        onSubmit={(e) => {
          e.preventDefault();
          sendQuestion(input);
        }}
      >
        <input
          className="apple-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Bu model veya yazıcınız hakkında sorun..."
          aria-label="Yerel yapay zekaya soru sor"
        />
        <button
          type="submit"
          className="apple-btn apple-btn-primary"
          disabled={!input.trim() || thinking}
          aria-label="Gönder"
        >
          <Send size={15} />
        </button>
      </form>
    </section>
  );
};
