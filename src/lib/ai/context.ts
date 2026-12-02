import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChatMessage } from './types';
import { aiContextMessageLimit } from './defaults';

interface DbMessage {
  sender_type: 'customer' | 'agent' | 'bot';
  content_type?: string | null;
  content_text: string | null;
  interactive_reply_id?: string | null;
}

function formatMessageForContext(m: DbMessage): string | null {
  const text = m.content_text?.trim() ?? '';
  const type = m.content_type ?? 'text';

  switch (type) {
    case 'text':
      return text || null;
    case 'interactive':
      if (text) return text;
      return m.interactive_reply_id
        ? `[Botão selecionado: ${m.interactive_reply_id}]`
        : '[Resposta de botão]';
    case 'location':
      return text
        ? `[Localização enviada pelo cliente: ${text}]`
        : '[Localização enviada pelo cliente]';
    case 'image':
      return text
        ? `[Imagem enviada com legenda: ${text}]`
        : '[Imagem/comprovante enviada sem legenda]';
    case 'audio':
      return text
        ? `[Áudio enviado pelo cliente: ${text}]`
        : '[Áudio enviado pelo cliente — não transcrito]';
    case 'video':
      return text
        ? `[Vídeo enviado com legenda: ${text}]`
        : '[Vídeo enviado sem legenda]';
    case 'document':
      return text
        ? `[Documento enviado: ${text}]`
        : '[Documento enviado]';
    case 'template':
      return text || '[Mensagem de modelo enviada]';
    default:
      return text || `[Mensagem (${type})]`;
  }
}

/**
 * Fetch the last N messages of a conversation and map them to the
 * provider-neutral chat shape. Customer messages become `user`; agent
 * and bot messages become `assistant`. Preserves interactive button
 * selections, shared locations, and media/audio placeholders so the
 * attendant never goes blind on non-text turns.
 *
 * Ordered oldest-first (chronological) so the transcript reads
 * naturally and the most recent customer message lands last.
 */
export async function buildConversationContext(
  db: SupabaseClient,
  conversationId: string,
  limit: number = aiContextMessageLimit()
): Promise<ChatMessage[]> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, content_type, content_text, interactive_reply_id')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw error;

  const rows = ((data ?? []) as DbMessage[]).reverse();
  const mapped: ChatMessage[] = [];
  for (const m of rows) {
    const content = formatMessageForContext(m);
    if (!content) continue;
    mapped.push({
      role: m.sender_type === 'customer' ? 'user' : 'assistant',
      content,
    });
  }
  return mapped;
}
