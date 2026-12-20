'use client';

import { useState, useMemo, useEffect } from 'react';
import { toast } from 'sonner';
import { CreditCard, Loader2, Send, Copy, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import type { Contact, Message } from '@/types';
import { parseSiteOrderToJson } from '@/lib/orders/site-order-parser';
import { extractAddressFromText } from '@/lib/orders/text-order-parser';

interface QuickPixButtonProps {
  conversationId: string;
  contact?: Contact | null;
  messages?: Message[];
  onSend: (text: string) => void;
  onSentMessage?: (message: Message) => void;
  disabled?: boolean;
  readOnly?: boolean;
}

function sanitizeDetectedAddress(raw: string | undefined | null): string {
  if (!raw) return '';
  const cleaned = raw.replace(/^[*_\s]+|[*_\s]+$/g, '').trim();
  if (!cleaned || cleaned.length <= 5) return '';
  if (/^(?:frete\s+)?gr[aá]tis\b/i.test(cleaned)) return '';
  if (
    /^(?:retirada|na loja|av\.?\s+industrial,?\s*750|r(?:ua|\.)?\s+marina,?\s*474)\b/i.test(
      cleaned
    )
  ) {
    return '';
  }
  return cleaned;
}

function extractItemsFromMessageText(text: string): string | null {
  const sitePayload = parseSiteOrderToJson(text);
  if (sitePayload && sitePayload.items.length > 0) {
    return sitePayload.items
      .map((item) => {
        const base = `${item.quantity}x ${item.name || item.sku || 'Item'}`;
        if (item.flavors?.length) {
          const fl = item.flavors
            .map((f) => `${f.quantity}x ${f.name || f.sku || ''}`.trim())
            .join(', ');
          return `${base} (${fl})`;
        }
        return base;
      })
      .join(', ');
  }

  const lines = text.split(/\r?\n/);
  const productLines: string[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    // Aceita `• 2x ...`, `- 2x ...`, `* 2x ...`, ou `1. 2x ...`
    if (!/^(?:[•*-]|\d+\.)\s+\d+\s*x\s+/i.test(trimmed)) {
      continue;
    }
    const cleaned = trimmed
      .replace(/\s*\[[A-Za-z0-9_\s.-]+\]/g, '')
      .replace(/\(\s*R\$\s*[\d.,]+\s*\)/gi, '')
      .trim();
    if (cleaned) productLines.push(cleaned);
  }

  return productLines.length > 0 ? productLines.join('\n') : null;
}

function extractAddressFromMessageText(text: string): string {
  const sitePayload = parseSiteOrderToJson(text);
  if (sitePayload?.deliveryAddress) {
    const cleanSiteAddr = sanitizeDetectedAddress(sitePayload.deliveryAddress);
    if (cleanSiteAddr) return cleanSiteAddr;
  }

  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const labelMatch =
      /(?:📍\s*)?\*?(?:Entregar\s+em|Endere[cç]o(?:\s+de\s+entrega)?|Local\s+de\s+entrega)\*?\s*:\*?\s*([^\n\r]+)/i.exec(
        line
      );
    if (labelMatch?.[1]) {
      const candidate = sanitizeDetectedAddress(labelMatch[1]);
      if (candidate) return candidate;
    }
  }

  const freeAddr = extractAddressFromText(text);
  return sanitizeDetectedAddress(freeAddr);
}

export function QuickPixButton({
  conversationId,
  contact,
  messages = [],
  onSentMessage,
  disabled = false,
  readOnly = false,
}: QuickPixButtonProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);

  // Detecta automaticamente valor, itens reais e endereço válido a partir do histórico recente
  const detected = useMemo(() => {
    let amount = '';
    let itemsText = 'Pedido La Empanadas';
    let address = '';

    const reversed = [...messages].reverse();
    const candidates = [
      ...reversed.filter(
        (m) => !(m.content_text || '').includes('Sabores confirmados pela cozinha')
      ),
      ...reversed.filter((m) =>
        (m.content_text || '').includes('Sabores confirmados pela cozinha')
      ),
    ];

    for (const m of candidates) {
      const text = m.content_text || '';
      if (!text) continue;

      if (!amount) {
        const totalMatch =
          text.match(
            /Total(?:\s+Estimado)?\s*\*?\s*:\*?\s*(?:R\$\s*)?([\d]+(?:[.,]\d{2})?)/i
          ) ||
          text.match(/R\$\s*([\d]+(?:[.,]\d{2})?)/i) ||
          text.match(/\b([\d]{2,4}[.,]\d{2})\b/);
        if (totalMatch && totalMatch[1]) {
          amount = totalMatch[1].replace('.', ',');
        }
      }

      if (itemsText === 'Pedido La Empanadas') {
        const extractedItems = extractItemsFromMessageText(text);
        if (extractedItems) {
          itemsText = extractedItems;
        }
      }

      if (!address) {
        const extractedAddr = extractAddressFromMessageText(text);
        if (extractedAddr) {
          address = extractedAddr;
        }
      }
    }

    return { amount, itemsText, address };
  }, [messages]);

  const [amountStr, setAmountStr] = useState(detected.amount || '');
  const [description, setDescription] = useState(
    detected.itemsText || 'Pedido La Empanadas'
  );
  const [addressStr, setAddressStr] = useState(detected.address || '');

  useEffect(() => {
    setGeneratedUrl(null);
    setAmountStr(detected.amount || '');
    setDescription(detected.itemsText || 'Pedido La Empanadas');
    setAddressStr(detected.address || '');
    // Reinicializa quando troca de conversa
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  function handleOpenChange(newOpen: boolean) {
    if (newOpen) {
      if (!amountStr && detected.amount) setAmountStr(detected.amount);
      if (
        description === 'Pedido La Empanadas' &&
        detected.itemsText !== 'Pedido La Empanadas'
      ) {
        setDescription(detected.itemsText);
      }
      if (!sanitizeDetectedAddress(addressStr) && detected.address) {
        setAddressStr(detected.address);
      } else if (!sanitizeDetectedAddress(addressStr) && addressStr) {
        setAddressStr('');
      }
    }
    setOpen(newOpen);
  }

  const parsedAmount = useMemo(() => {
    const clean = amountStr
      .replace(/\s+/g, '')
      .replace('R$', '')
      .replace(',', '.');
    const num = parseFloat(clean);
    return isNaN(num) ? 0 : num;
  }, [amountStr]);

  async function dispatchInteractiveButton(paymentUrl: string, title: string, cleanAddress?: string) {
    const ctaRes = await fetch('/api/orders/send-payment-cta', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId,
        contactId: contact?.id,
        paymentUrl,
        itemsSummary: title,
        deliveryKind: 'delivery',
        deliveryAddress: cleanAddress,
        total: parsedAmount,
      }),
    });

    const ctaData = (await (typeof ctaRes.clone === 'function'
      ? ctaRes.clone()
      : ctaRes
    )
      .json()
      .catch(() => null)) as {
      ok?: boolean;
      error?: string;
      sentMessage?: Message | null;
    } | null;

    if (!ctaRes.ok || !ctaData?.ok) {
      toast.error(
        ctaData?.error ??
          'Link gerado, mas não foi possível enviar o botão interativo no WhatsApp.'
      );
      return false;
    }

    if (ctaData.sentMessage) {
      onSentMessage?.(ctaData.sentMessage);
    }
    toast.success('Botão de pagamento Mercado Pago enviado na conversa!');
    setOpen(false);
    return true;
  }

  async function handleGenerate(shouldSendToChat: boolean) {
    if (parsedAmount <= 0) {
      toast.error('Informe um valor válido em reais (ex: 42,00).');
      return;
    }

    setLoading(true);
    try {
      const title = description.trim() || 'Pedido La Empanadas';
      const cleanAddress = sanitizeDetectedAddress(addressStr) || undefined;
      const payerName = contact?.name || undefined;
      const payerPhone = contact?.phone || undefined;

      const res = await fetch('/api/payments/mercado-pago', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [
            {
              title:
                title.length > 120 ? title.substring(0, 117) + '...' : title,
              // Preserve the full cart identity; a shortened display title can
              // otherwise collapse different long descriptions at equal totals.
              description: title,
              quantity: 1,
              unitPrice: parsedAmount,
            },
          ],
          payerName,
          payerPhone,
          contactId: contact?.id,
          conversationId,
          deliveryKind: 'delivery',
          deliveryAddress: cleanAddress,
        }),
      });

      const data = (await (typeof res.clone === 'function' ? res.clone() : res)
        .json()
        .catch(() => null)) as {
        paymentUrl?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.paymentUrl) {
        toast.error(
          data?.error ??
            'Não foi possível gerar o link do Mercado Pago. Verifique a integração.'
        );
        return;
      }

      setGeneratedUrl(data.paymentUrl);

      if (shouldSendToChat) {
        await dispatchInteractiveButton(data.paymentUrl, title, cleanAddress);
      } else {
        toast.success('Link gerado com sucesso!');
      }
    } catch (err) {
      console.error('[QuickPixButton] Erro ao gerar link:', err);
      toast.error('Erro de conexão ao gerar botão do Mercado Pago.');
    } finally {
      setLoading(false);
    }
  }

  async function handleResendExisting() {
    if (!generatedUrl) return;
    setLoading(true);
    try {
      const title = description.trim() || 'Pedido La Empanadas';
      const cleanAddress = sanitizeDetectedAddress(addressStr) || undefined;
      await dispatchInteractiveButton(generatedUrl, title, cleanAddress);
    } catch (err) {
      console.error('[QuickPixButton] Erro ao reenviar botão:', err);
      toast.error('Erro de conexão ao reenviar botão no WhatsApp.');
    } finally {
      setLoading(false);
    }
  }

  async function handleCopy() {
    if (!generatedUrl) return;
    try {
      await navigator.clipboard.writeText(generatedUrl);
      setCopied(true);
      toast.success('Link copiado para a área de transferência!');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Não foi possível copiar o link.');
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        disabled={disabled || readOnly}
        title="Gerar botão de pagamento Mercado Pago / Pix"
        className="focus-visible:ring-ring inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-50 px-2.5 text-xs font-semibold text-emerald-700 shadow-xs transition-colors hover:bg-emerald-100/80 focus-visible:ring-1 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-900/60"
      >
        <CreditCard className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
        <span className="hidden sm:inline">💳 Gerar Link Pix</span>
        <span className="sm:hidden">Pix</span>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        side="top"
        className="border-border bg-popover w-84 p-4 shadow-lg"
      >
        <div className="space-y-3.5">
          <div className="border-border/60 flex items-center justify-between border-b pb-1">
            <div className="text-foreground flex items-center gap-1.5 text-sm font-semibold">
              <CreditCard className="h-4 w-4 text-emerald-500" />
              <span>Enviar Botão Mercado Pago</span>
            </div>
            {parsedAmount > 0 && (
              <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-xs font-medium text-emerald-600 dark:text-emerald-400">
                R$ {parsedAmount.toFixed(2).replace('.', ',')}
              </span>
            )}
          </div>

          <div className="space-y-2">
            <div>
              <Label htmlFor="pix-amount" className="text-xs font-medium">
                Valor Total (R$) <span className="text-destructive">*</span>
              </Label>
              <div className="relative mt-1">
                <span className="text-muted-foreground absolute top-2 left-2.5 text-xs font-medium">
                  R$
                </span>
                <Input
                  id="pix-amount"
                  placeholder="42,00"
                  value={amountStr}
                  onChange={(e) => setAmountStr(e.target.value)}
                  className="h-8 pl-8 text-sm font-medium"
                />
              </div>
            </div>

            <div>
              <Label htmlFor="pix-desc" className="text-xs font-medium">
                Descrição dos Itens
              </Label>
              <Input
                id="pix-desc"
                placeholder="Ex: 3x Empanada de Carne com Ovos"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="mt-1 h-8 text-xs"
              />
            </div>

            <div>
              <Label htmlFor="pix-address" className="text-xs font-medium">
                Endereço de Entrega (opcional)
              </Label>
              <Input
                id="pix-address"
                placeholder="Rua, número e bairro"
                value={addressStr}
                onChange={(e) => setAddressStr(e.target.value)}
                className="mt-1 h-8 text-xs"
              />
            </div>
          </div>

          {generatedUrl && (
            <div className="bg-muted/60 border-border/80 space-y-1.5 rounded-md border p-2 text-xs">
              <span className="text-muted-foreground text-[10px] font-semibold tracking-wider uppercase">
                Botão Gerado:
              </span>
              <p className="text-foreground truncate font-mono text-[11px] break-all">
                {generatedUrl}
              </p>
              <div className="flex gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopy}
                  className="h-6 flex-1 px-2 text-[11px]"
                >
                  {copied ? (
                    <>
                      <Check className="mr-1 h-3 w-3 text-emerald-500" />
                      Copiado!
                    </>
                  ) : (
                    <>
                      <Copy className="mr-1 h-3 w-3" />
                      Copiar Link
                    </>
                  )}
                </Button>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={() => handleResendExisting()}
                  disabled={loading}
                  className="h-6 flex-1 bg-emerald-600 px-2 text-[11px] text-white hover:bg-emerald-700"
                >
                  <Send className="mr-1 h-3 w-3" />
                  Reenviar Botão
                </Button>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-1.5 pt-1">
            <Button
              type="button"
              onClick={() => handleGenerate(true)}
              disabled={loading || parsedAmount <= 0}
              className="h-8 w-full gap-1.5 bg-emerald-600 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700"
            >
              {loading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Enviando Botão...
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />⚡ Gerar e Enviar Botão no WhatsApp
                </>
              )}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
