'use client';

import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, Loader2, Store } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { STORE_PICKUP_ADDRESS } from '@/lib/orders/delivery-templates';
import type { OrderDraft } from '@/lib/orders/order-draft';
import type { Message } from '@/types';

interface OrderConfirmationBannerProps {
  conversationId: string;
  messagesCount: number;
  sessionExpired: boolean;
  onSentMessage: (message: Message) => void;
  onSendOutOfStockNotice: (text: string) => void;
}

export function OrderConfirmationBanner({
  conversationId,
  messagesCount,
  sessionExpired,
  onSentMessage,
  onSendOutOfStockNotice,
}: OrderConfirmationBannerProps) {
  const [draft, setDraft] = useState<OrderDraft | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadDraft = useCallback(async () => {
    if (!conversationId) return;
    try {
      const res = await fetch(
        `/api/orders/confirm-and-charge?conversationId=${encodeURIComponent(conversationId)}`
      );
      if (!res.ok) return;
      const data = (await res.json()) as { draft?: OrderDraft | null };
      setDraft(data.draft ?? null);
    } catch {
      // Silencia falhas de rede em polling leve
    }
  }, [conversationId]);

  useEffect(() => {
    void loadDraft();
  }, [loadDraft, messagesCount]);

  if (
    !draft ||
    !draft.items?.length ||
    draft.stage === 'payment_created' ||
    draft.stage === 'collecting'
  ) {
    return null;
  }

  const isCustomerConfirmed = draft.stage === 'awaiting_restaurant';
  const isRetirada = draft.deliveryKind === 'retirada';
  const hasAddress = isRetirada || Boolean(draft.deliveryAddress?.trim());
  const hasUnresolved = (draft.unresolved?.length ?? 0) > 0;
  const totalFormatted = `R$ ${Number(draft.total || 0).toFixed(2).replace('.', ',')}`;

  async function handleConfirmAndCharge(
    mode: 'online_payment' | 'retirada_balcao' = 'online_payment'
  ) {
    if (sessionExpired) {
      toast.error(
        'Janela de 24h encerrada no WhatsApp. Envie um template primeiro.'
      );
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/orders/confirm-and-charge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, mode }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        sentMessage?: Message | null;
      } | null;

      if (!res.ok || !data?.ok) {
        toast.error(
          data?.error ??
            'Não foi possível confirmar o pedido e enviar o pagamento.'
        );
        return;
      }

      if (data.sentMessage) {
        onSentMessage(data.sentMessage);
      }
      setDraft(null);
      toast.success(
        mode === 'retirada_balcao'
          ? 'Retirada confirmada na cozinha e enviada ao cliente!'
          : 'Sabores confirmados! Botão Mercado Pago + Pix enviados ao cliente.'
      );
    } catch {
      toast.error('Erro de conexão ao confirmar pedido.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleWarnSoldOut() {
    const flavorNames = draft?.items.map((i) => i.title).join(', ') ?? '';
    onSendOutOfStockNotice(
      `Oi! Conferimos agora na cozinha e infelizmente acabou um dos sabores (${flavorNames}). Qual outro sabor você prefere colocar no lugar para já liberarmos o link/Pix do pedido?`
    );
  }

  return (
    <div className="border-t border-emerald-500/30 bg-emerald-50/80 px-4 py-3 dark:bg-emerald-950/30">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white">
              {isCustomerConfirmed
                ? '⏳ Cliente confirmou — Conferir sabores na cozinha'
                : '📋 Carrinho montado na conversa'}
            </span>
            <span className="font-semibold text-emerald-900 dark:text-emerald-200">
              Total: {totalFormatted}
            </span>
          </div>
          <p className="text-foreground font-medium">
            {draft.items
              .map(
                (it) =>
                  `${it.quantity}x ${it.title}${it.notes ? ` (${it.notes})` : ''}`
              )
              .join(' • ')}
          </p>
          <p className="text-muted-foreground">
            {isRetirada
              ? `🛍️ Retirada na loja (${STORE_PICKUP_ADDRESS})`
              : draft.deliveryAddress
                ? `📍 Entrega: ${draft.deliveryAddress}`
                : '⚠️ Aguardando endereço completo do cliente'}
            {draft.unresolved?.length
              ? ` • ⚠️ Revisar: ${draft.unresolved.join('; ')}`
              : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={submitting || sessionExpired}
            onClick={handleWarnSoldOut}
            className="h-8 text-xs border-amber-500/50 text-amber-800 hover:bg-amber-100/60 dark:text-amber-300"
          >
            <AlertTriangle className="mr-1 h-3.5 w-3.5" />
            Sabor esgotou
          </Button>

          {isRetirada && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting || sessionExpired}
              onClick={() => void handleConfirmAndCharge('retirada_balcao')}
              className="h-8 text-xs"
            >
              <Store className="mr-1 h-3.5 w-3.5" />
              Confirmar (Pagar na Loja)
            </Button>
          )}

          <Button
            type="button"
            size="sm"
            disabled={submitting || sessionExpired || !hasAddress || hasUnresolved}
            title={
              hasUnresolved
                ? 'Resolva os itens não confirmados antes de enviar o pagamento deste rascunho'
                : undefined
            }
            onClick={() => void handleConfirmAndCharge('online_payment')}
            className="h-8 bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700"
          >
            {submitting ? (
              <>
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                Enviando...
              </>
            ) : (
              <>
                <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                Confirmar Sabores e Enviar Pagamento
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
