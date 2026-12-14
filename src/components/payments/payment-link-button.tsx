'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { CreditCard, Copy, Check, Loader2, MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface PaymentLinkButtonProps {
  /** Título/descrição do pedido (ex.: "Pedido #123 — La Empanadas"). */
  title: string;
  /** Valor total do pedido em reais (BRL). */
  amount: number;
  /** Referência externa opcional (ex.: ID do pedido). */
  externalReference?: string;
  /** Nome do cliente, apenas informativo na preferência. */
  payerName?: string;
  /** Contato vinculado para envio do botão interativo CTA no WhatsApp. */
  contactId?: string;
  /** Conversa vinculada opcional. */
  conversationId?: string;
}

/**
 * Botão de geração de pagamento via Mercado Pago com envio de botão interativo CTA no WhatsApp.
 */
export function PaymentLinkButton({
  title,
  amount,
  externalReference,
  payerName,
  contactId,
  conversationId,
}: PaymentLinkButtonProps) {
  const [loading, setLoading] = useState(false);
  const [sendingCta, setSendingCta] = useState(false);
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function handleGenerate() {
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error(
        'Defina um valor válido para o pedido antes de gerar o pagamento.'
      );
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/payments/mercado-pago', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{ title, quantity: 1, unitPrice: amount }],
          externalReference,
          payerName,
          ...(contactId ? { contactId } : {}),
          ...(conversationId ? { conversationId } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        paymentUrl?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.paymentUrl) {
        toast.error(
          data?.error ??
            'Não foi possível gerar o pagamento. Tente novamente.'
        );
        return;
      }

      setPaymentUrl(data.paymentUrl);
      toast.success('Pagamento Mercado Pago gerado!');
    } catch {
      toast.error('Erro de rede ao gerar o pagamento.');
    } finally {
      setLoading(false);
    }
  }

  async function handleCopy() {
    if (!paymentUrl) return;
    try {
      await navigator.clipboard.writeText(paymentUrl);
      setCopied(true);
      toast.success('Link copiado para a área de transferência.');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Não foi possível copiar o link.');
    }
  }

  async function handleSendWhatsapp() {
    if (!paymentUrl) return;
    if (!contactId && !conversationId) {
      toast.error(
        'Vincule um contato ao pedido para enviar o botão interativo no WhatsApp.'
      );
      return;
    }
    setSendingCta(true);
    try {
      const res = await fetch('/api/orders/send-payment-cta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId,
          contactId,
          paymentUrl,
          itemsSummary: title,
          total: amount,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        toast.error(
          data?.error ??
            'Não foi possível enviar o botão de pagamento no WhatsApp.'
        );
        return;
      }

      toast.success('Botão de pagamento enviado no WhatsApp do cliente!');
    } catch {
      toast.error('Erro de conexão ao enviar botão no WhatsApp.');
    } finally {
      setSendingCta(false);
    }
  }

  return (
    <div className="border-border bg-muted/50 space-y-2 rounded-lg border p-3">
      <p className="text-muted-foreground text-xs font-medium tracking-wider uppercase">
        Pagamento (Mercado Pago)
      </p>

      {!paymentUrl ? (
        <Button
          type="button"
          onClick={() => void handleGenerate()}
          disabled={loading}
          className="w-full"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <CreditCard className="h-4 w-4" />
          )}
          Gerar botão de pagamento
        </Button>
      ) : (
        <div className="space-y-2">
          <p className="bg-background text-muted-foreground rounded-md px-2 py-1.5 text-xs break-all">
            {paymentUrl}
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleCopy()}
              className="flex-1"
            >
              {copied ? (
                <Check className="h-4 w-4" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
              Copiar link
            </Button>
            <Button
              type="button"
              disabled={sendingCta}
              onClick={() => void handleSendWhatsapp()}
              className="flex-1"
            >
              {sendingCta ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <MessageCircle className="h-4 w-4" />
              )}
              Enviar botão no WhatsApp
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
