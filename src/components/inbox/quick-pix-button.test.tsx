import type { ReactElement, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (initial: unknown) => [initial, vi.fn()],
  useMemo: (compute: () => unknown) => compute(),
  useEffect: () => undefined,
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
import { QuickPixButton } from './quick-pix-button';
import type { Contact, Message } from '@/types';

type Element = ReactElement<{
  children?: ReactNode;
  onClick?: () => Promise<void>;
}>;
function text(node: ReactNode): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(text).join('');
  return node && typeof node === 'object' && 'props' in node
    ? text((node as Element).props.children)
    : '';
}
function generate(node: ReactNode): (() => Promise<void>) | undefined {
  if (Array.isArray(node)) return node.map(generate).find(Boolean);
  if (!node || typeof node !== 'object' || !('props' in node)) return;
  const element = node as Element;
  if (element.props.onClick && text(node).includes('Gerar e Enviar'))
    return element.props.onClick;
  return generate(element.props.children);
}

describe('QuickPixButton', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps full cart description in the payment snapshot and sends interactive CTA button instead of plain-text URL', async () => {
    const description = `• 2x ${'Empanada especial '.repeat(15)}`.trim();
    const onSend = vi.fn();
    const onSentMessage = vi.fn();
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async (url: string) => {
      if (url === '/api/payments/mercado-pago') {
        return Response.json({
          ok: true,
          paymentUrl: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=1',
          orderId: 'ord-1',
          externalReference: 'PED-1',
        }
    );
      }
      return Response.json({
        ok: true,
        sentMessage: { id: 'msg-cta-1', content_type: 'interactive' },
      }
    );
    });
    vi.stubGlobal('fetch', fetch);
    const tree = QuickPixButton({
      conversationId: 'conversation',
      contact: { id: 'contact' } as Contact,
      messages: [
        { content_text: `${description}\nTotal: R$ 28,00` } as Message,
      ],
      onSend,
      onSentMessage,
    });
    const send = generate(tree);
    expect(send).toBeTypeOf('function');
    await send!();

    // 1. First call creates single canonical Mercado Pago preference
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][0]).toBe('/api/payments/mercado-pago');
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(body.items[0].description).toBe(description);
    expect(body.items[0].title.length).toBeLessThanOrEqual(120);

    // 2. Second call dispatches WhatsApp interactive CTA button (never plain-text link via onSend)
    expect(fetch.mock.calls[1][0]).toBe('/api/orders/send-payment-cta');
    expect(onSend).not.toHaveBeenCalled();
    expect(onSentMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'msg-cta-1', content_type: 'interactive' })
    );
  });

  it('never extracts "* GRÁTIS" from previous bot shipping lines and captures real site items and address', async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () =>
        Response.json({
          ok: true,
          paymentUrl: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=2',
          sentMessage: { id: 'msg-cta-2', content_type: 'interactive' },
        })
    );
    vi.stubGlobal('fetch', fetch);

    const messages = [
      {
        content_text: `*LA EMPANADAS - NOVO PEDIDO* 🥟

*Cliente:* Luciano Cordeiro dos Santos
*Entregar em:* Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP (Casa)
*Pagamento:* Cartão de Crédito

*Itens do Pedido:*
- 3x Empanada Carne com Ovo [emp_carne]

*Total Estimado:* R$ 42,00`,
      },
      {
        content_text: `✅ *Sabores confirmados pela cozinha!*
1. 2x Empanada de Carne com Ovos
🚚 *Entrega:* GRÁTIS
📍 *Entrega:* * GRÁTIS
💵 *Total: R$ 42,00*`,
      },
    ] as Message[];

    const tree = QuickPixButton({
      conversationId: 'conv-luciano',
      contact: { id: 'contact-luciano', name: 'Luciano' } as Contact,
      messages,
      onSend: vi.fn(),
    });
    const send = generate(tree);
    await send!();

    const mpBody = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(mpBody.deliveryAddress).toBe(
      'Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP (Casa)'
    );
    expect(mpBody.deliveryAddress).not.toContain('GRÁTIS');
    expect(mpBody.items[0].description).toContain('3x Empanada Carne com Ovo');
  });
});
