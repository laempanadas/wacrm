// ============================================================
// /api/finance/integrations — Credenciais Encriptadas (AES-256-GCM) iFood v3.0 / Keeta / 99Food
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  ensureAccountFinancialSeeded,
  isFinancialMigrationMissingError,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';
import { encryptChannelSecret } from '@/lib/integrations/channels/ifood-financial-connector';
import type {
  ChannelCredentialStatusView,
  ExternalMarketplaceChannel,
} from '@/lib/finance/types';

const EXTERNAL_CHANNELS: readonly ExternalMarketplaceChannel[] = [
  'IFOOD',
  'KEETA',
  '99FOOD',
] as const;

function buildEmptyStatusList(): ChannelCredentialStatusView[] {
  return EXTERNAL_CHANNELS.map((ch) => ({
    channel: ch,
    merchant_id: null,
    client_id: null,
    has_client_secret: false,
    is_enabled: false,
    status: 'not_configured',
    last_sync_at: null,
    last_error: null,
  }));
}

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);

    if (seedState.migrationPending) {
      return NextResponse.json({
        integrations: buildEmptyStatusList(),
        migrationPending: true,
      });
    }

    // NUNCA seleciona nem retorna `client_secret_encrypted` em texto para o cliente!
    const { data, error } = await supabase
      .from('financial_channel_credentials')
      .select(
        'channel, merchant_id, client_id, client_secret_encrypted, is_enabled, status, last_sync_at, last_error'
      )
      .eq('account_id', accountId);

    if (error) {
      if (isFinancialMigrationMissingError(error)) {
        return NextResponse.json({
          integrations: buildEmptyStatusList(),
          migrationPending: true,
        });
      }
      throw error;
    }

    const byChannel = new Map<string, Record<string, unknown>>();
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      byChannel.set(String(row.channel), row);
    }

    const integrations: ChannelCredentialStatusView[] = EXTERNAL_CHANNELS.map(
      (ch) => {
        const row = byChannel.get(ch);
        if (!row) {
          return {
            channel: ch,
            merchant_id: null,
            client_id: null,
            has_client_secret: false,
            is_enabled: false,
            status: 'not_configured',
            last_sync_at: null,
            last_error: null,
          };
        }
        return {
          channel: ch,
          merchant_id:
            typeof row.merchant_id === 'string' ? row.merchant_id : null,
          client_id: typeof row.client_id === 'string' ? row.client_id : null,
          has_client_secret: Boolean(row.client_secret_encrypted),
          is_enabled: Boolean(row.is_enabled),
          status:
            (row.status as ChannelCredentialStatusView['status']) ??
            'not_configured',
          last_sync_at:
            typeof row.last_sync_at === 'string' ? row.last_sync_at : null,
          last_error:
            typeof row.last_error === 'string' ? row.last_error : null,
        };
      }
    );

    return NextResponse.json({ integrations, migrationPending: false });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);
    if (seedState.migrationPending) {
      return migrationPendingResponse();
    }

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const channel = body?.channel as ExternalMarketplaceChannel;
    if (!(EXTERNAL_CHANNELS as readonly string[]).includes(channel)) {
      return NextResponse.json(
        { error: 'Canal externo inválido (use IFOOD, KEETA ou 99FOOD).' },
        { status: 400 }
      );
    }

    const merchantId =
      typeof body?.merchant_id === 'string' && body.merchant_id.trim()
        ? body.merchant_id.trim()
        : null;
    const clientId =
      typeof body?.client_id === 'string' && body.client_id.trim()
        ? body.client_id.trim()
        : null;
    const plainSecret =
      typeof body?.client_secret === 'string' && body.client_secret.trim()
        ? body.client_secret.trim()
        : null;

    const existing = await supabase
      .from('financial_channel_credentials')
      .select('client_secret_encrypted')
      .eq('account_id', accountId)
      .eq('channel', channel)
      .maybeSingle();

    if (existing.error) throw existing.error;

    const encryptedSecret = plainSecret
      ? encryptChannelSecret(plainSecret)
      : ((existing.data?.client_secret_encrypted as string | undefined) ??
        null);

    // Permite salvar apenas Client ID + Client Secret e descobrir o Merchant ID automaticamente ao clicar em Testar OAuth2
    const hasOAuthCreds = Boolean(clientId && encryptedSecret);

    const { error } = await supabase
      .from('financial_channel_credentials')
      .upsert(
        {
          account_id: accountId,
          channel,
          merchant_id: merchantId,
          client_id: clientId,
          client_secret_encrypted: encryptedSecret,
          status: hasOAuthCreds
            ? 'configured_pending_activation'
            : 'not_configured',
        },
        { onConflict: 'account_id,channel' }
      );

    if (error) throw error;

    return NextResponse.json({
      ok: true,
      channel,
      status: hasOAuthCreds ? 'configured_pending_activation' : 'not_configured',
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
