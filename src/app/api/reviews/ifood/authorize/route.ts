// ============================================================
// POST /api/reviews/ifood/authorize — Fluxo Distribuído userCode + authorizationCode p/ App Review v2.0 (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { IfoodApiError } from '@/lib/integrations/channels/ifood-financial-connector';
import {
  completeIfoodReviewDistributedAuth,
  IfoodReviewCredentialsMissingError,
  isIfoodReviewsMigrationMissingError,
  reviewsMigrationPendingResponse,
  startIfoodReviewDistributedAuth,
} from '@/lib/integrations/channels/ifood-review-service';

export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const action = typeof body?.action === 'string' ? body.action : '';

    if (action === 'request_user_code') {
      const result = await startIfoodReviewDistributedAuth(supabase, accountId);
      return NextResponse.json(result);
    }

    if (action === 'exchange_code') {
      const authorizationCode =
        typeof body?.authorization_code === 'string'
          ? body.authorization_code.trim()
          : '';
      const encryptedVerifier =
        typeof body?.encrypted_verifier === 'string'
          ? body.encrypted_verifier.trim()
          : '';

      if (!authorizationCode || !encryptedVerifier) {
        return NextResponse.json(
          {
            error:
              'Informe o código de autorização gerado no Portal do Parceiro iFood.',
          },
          { status: 400 }
        );
      }

      const result = await completeIfoodReviewDistributedAuth(
        supabase,
        accountId,
        {
          authorizationCode,
          encryptedVerifier,
        }
      );
      return NextResponse.json(result);
    }

    return NextResponse.json(
      { error: 'Ação inválida (use request_user_code ou exchange_code).' },
      { status: 400 }
    );
  } catch (err) {
    if (isIfoodReviewsMigrationMissingError(err)) {
      return reviewsMigrationPendingResponse();
    }
    if (err instanceof IfoodReviewCredentialsMissingError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof IfoodApiError) {
      return NextResponse.json(
        {
          error: err.message,
          upstreamStatus: err.status,
          diagnosticCode: err.diagnosticCode,
          referenceId: err.referenceId,
        },
        { status: err.status >= 400 && err.status < 500 ? 400 : 502 }
      );
    }
    return toErrorResponse(err);
  }
}
