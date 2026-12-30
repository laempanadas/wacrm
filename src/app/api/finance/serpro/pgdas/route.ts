// ============================================================
// GET & POST /api/finance/serpro/pgdas
// Consultas, Simulação Local e Apuração Oficial PGDAS-D / PGDAS-D 2027 (Admin+)
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { loadSerproConfigFromEnv } from '@/lib/integrations/serpro/config';
import {
  buildPgdasDeclaracaoPayload,
  SerproPgdasClient,
} from '@/lib/integrations/serpro/pgdas-client';
import {
  SerproError,
  type PgdasAtividadeReceitaInput,
  type PgdasFolhaSalarioMesInput,
} from '@/lib/integrations/serpro/types';

// Obrigatório Node.js Runtime na Vercel para mTLS com certificado A1
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    await requireRole('admin');
    const sp = request.nextUrl.searchParams;
    const action = (sp.get('action') ?? 'declaracoes').trim();
    const pa = sp.get('pa')?.trim() || undefined;
    const ano = sp.get('ano')?.trim() || undefined;
    const cnpj = sp.get('cnpj')?.trim() || undefined;
    const idServico = sp.get('idServico')?.trim() || undefined;

    const config = loadSerproConfigFromEnv();
    const client = new SerproPgdasClient(config);

    if (action === 'ultima_declaracao') {
      if (!pa) {
        return NextResponse.json(
          { error: 'Informe o parâmetro pa (AAAAMM).' },
          { status: 400 }
        );
      }
      const res = await client.consultarUltimaDeclaracaoComRecibo({
        cnpjContribuinte: cnpj,
        periodoApuracao: pa,
        idServicoOverride: idServico,
      });
      return NextResponse.json({
        ok: true,
        mensagens: res.mensagens,
        responseId: res.responseId,
        data: res.parsedDados,
      });
    }

    if (action === 'extrato_das') {
      const numeroDas = sp.get('numeroDas')?.trim() ?? '';
      const res = await client.consultarExtratoDas({
        cnpjContribuinte: cnpj,
        numeroDas,
        periodoApuracao: pa,
        idServicoOverride: idServico,
      });
      return NextResponse.json({
        ok: true,
        mensagens: res.mensagens,
        responseId: res.responseId,
        data: res.parsedDados,
      });
    }

    if (action === 'apoio_2027') {
      const res = await client.consultarApoioPgdas2027({
        cnpjContribuinte: cnpj,
        idServico,
      });
      return NextResponse.json({
        ok: true,
        mensagens: res.mensagens,
        responseId: res.responseId,
        data: res.parsedDados,
      });
    }

    const res = await client.consultarDeclaracoes({
      cnpjContribuinte: cnpj,
      periodoApuracao: pa,
      anoCalendario: ano,
      idServicoOverride: idServico,
    });

    return NextResponse.json({
      ok: true,
      mensagens: res.mensagens,
      responseId: res.responseId,
      data: res.parsedDados,
    });
  } catch (err) {
    if (err instanceof SerproError) {
      return NextResponse.json(
        {
          ok: false,
          error: err.message,
          code: err.code,
          mensagens: err.serproMessages,
          responseId: err.responseId,
        },
        { status: err.httpStatus }
      );
    }
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    await requireRole('admin');
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    if (!body) {
      return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
    }

    const action =
      typeof body.action === 'string'
        ? body.action.trim()
        : 'simular_declaracao';
    const periodoApuracao =
      typeof body.periodo_apuracao === 'string'
        ? body.periodo_apuracao.trim()
        : '';
    const cnpjContribuinte =
      typeof body.cnpj_contribuinte === 'string'
        ? body.cnpj_contribuinte.trim()
        : undefined;

    const config = loadSerproConfigFromEnv();
    const client = new SerproPgdasClient(config);

    if (action === 'gerar_das') {
      const res = await client.gerarDas({
        cnpjContribuinte,
        periodoApuracao,
        dataConsolidacao:
          typeof body.data_consolidacao === 'string'
            ? body.data_consolidacao
            : undefined,
        confirmarEmissaoOficial: body.confirmar_emissao === true,
        idServicoOverride:
          typeof body.id_servico === 'string' ? body.id_servico : undefined,
      });
      return NextResponse.json({
        ok: true,
        mensagens: res.mensagens,
        responseId: res.responseId,
        data: res.parsedDados,
      });
    }

    const receitaCompetenciaCents = Number(body.receita_competencia_cents ?? 0);
    const atividades = Array.isArray(body.atividades)
      ? (body.atividades as PgdasAtividadeReceitaInput[])
      : [];
    const folhaSalarios = Array.isArray(body.folha_salarios_12m)
      ? (body.folha_salarios_12m as PgdasFolhaSalarioMesInput[])
      : undefined;

    if (action === 'simular_declaracao') {
      const simulated = buildPgdasDeclaracaoPayload(
        {
          cnpjContribuinte,
          periodoApuracao,
          regimeApuracao: 'COMPETENCIA',
          receitaPaCompetenciaCents: receitaCompetenciaCents,
          retificadora: Boolean(body.retificadora),
          atividades,
          folhaSalarios12Meses: folhaSalarios,
          receitaMercadoExternoCents: Number(
            body.receita_mercado_externo_cents ?? 0
          ),
          confirmarTransmissaoOficial: false,
          idServicoOverride:
            typeof body.id_servico === 'string' ? body.id_servico : undefined,
        },
        config.cnpjContribuinte
      );
      return NextResponse.json({
        ok: true,
        dryRun: true,
        idSistema: simulated.idSistema,
        idServico: simulated.idServico,
        payloadPreview: simulated.dadosObj,
      });
    }

    if (action === 'transmitir_declaracao') {
      const res = await client.transmitirDeclaracaoPgdas({
        cnpjContribuinte,
        periodoApuracao,
        regimeApuracao: 'COMPETENCIA',
        receitaPaCompetenciaCents: receitaCompetenciaCents,
        retificadora: Boolean(body.retificadora),
        atividades,
        folhaSalarios12Meses: folhaSalarios,
        receitaMercadoExternoCents: Number(
          body.receita_mercado_externo_cents ?? 0
        ),
        confirmarTransmissaoOficial: body.confirmar_transmissao === true,
        idServicoOverride:
          typeof body.id_servico === 'string' ? body.id_servico : undefined,
      });

      return NextResponse.json({
        ok: true,
        dryRun: false,
        mensagens: res.mensagens,
        responseId: res.responseId,
        data: res.parsedDados,
      });
    }

    return NextResponse.json(
      { error: `Ação desconhecida: "${action}".` },
      { status: 400 }
    );
  } catch (err) {
    if (err instanceof SerproError) {
      return NextResponse.json(
        {
          ok: false,
          error: err.message,
          code: err.code,
          mensagens: err.serproMessages,
          responseId: err.responseId,
        },
        { status: err.httpStatus }
      );
    }
    return toErrorResponse(err);
  }
}
