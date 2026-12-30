// ============================================================
// GET & POST /api/finance/serpro/pgdas
// Receita Integra — PGDAS-D 2027 (`api.receitafederal.gov.br/pgdasd2027/v1`) (Admin+)
//   - GET  ?action=declaracao_recibo&numeroDeclaracao=... -> /consultar-declaracao-recibo (CONSDECREC13)
//   - POST action=simular_declaracao                      -> Validação estrutural local (R$ 0)
//   - POST action=calcular_oficial_sem_transmitir         -> /entregar-declaracao (indicadorTransmissao: false)
//   - POST action=transmitir_declaracao                   -> /entregar-declaracao (indicadorTransmissao: true)
//   - POST action=gerar_das                               -> /gerar-das (GERARDAS12)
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
  type PgdasValorDevidoItem,
} from '@/lib/integrations/serpro/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    await requireRole('admin');
    const sp = request.nextUrl.searchParams;
    const action = (sp.get('action') ?? 'declaracao_recibo').trim();
    const numeroDeclaracao = sp.get('numeroDeclaracao')?.trim() || undefined;
    const pa = sp.get('pa')?.trim() || undefined;
    const ano = sp.get('ano')?.trim() || undefined;
    const cnpj = sp.get('cnpj')?.trim() || undefined;
    const autor = sp.get('autor')?.trim() || undefined;
    const idServico = sp.get('idServico')?.trim() || undefined;

    const config = loadSerproConfigFromEnv();
    const client = new SerproPgdasClient(config);

    if (action === 'declaracao_recibo' || numeroDeclaracao) {
      if (!numeroDeclaracao) {
        return NextResponse.json(
          {
            ok: false,
            error:
              'Informe o parâmetro numeroDeclaracao (17 dígitos, ex: 00000000202701001).',
          },
          { status: 400 }
        );
      }
      const res = await client.consultarDeclaracaoRecibo2027({
        cnpjContribuinte: cnpj,
        autorPedidoDocumento: autor,
        numeroDeclaracao,
        idServicoOverride: idServico,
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
      autorPedidoDocumento: autor,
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
      typeof body.cnpj_contribuinte === 'string' &&
      body.cnpj_contribuinte.trim()
        ? body.cnpj_contribuinte.trim()
        : undefined;
    const autorPedidoDocumento =
      typeof body.autor_documento === 'string' && body.autor_documento.trim()
        ? body.autor_documento.trim()
        : undefined;

    const receitaCompetenciaCents = Number(body.receita_competencia_cents ?? 0);
    const atividades = Array.isArray(body.atividades)
      ? (body.atividades as PgdasAtividadeReceitaInput[])
      : [];
    const folhaSalarios = Array.isArray(body.folha_salarios_12m)
      ? (body.folha_salarios_12m as PgdasFolhaSalarioMesInput[])
      : undefined;
    const valoresParaComparacao = Array.isArray(body.valores_para_comparacao)
      ? (body.valores_para_comparacao as PgdasValorDevidoItem[])
      : undefined;

    if (action === 'simular_declaracao') {
      // Validação estrutural local 100% offline (funciona até mesmo antes de configurar token)
      const fallbackCnpj =
        cnpjContribuinte ||
        process.env.RECEITA_INTEGRA_CNPJ ||
        process.env.SERPRO_CNPJ_CONTRIBUINTE ||
        process.env.SERPRO_CNPJ_CONTRATANTE;

      const simulated = buildPgdasDeclaracaoPayload(
        {
          cnpjContribuinte,
          autorPedidoDocumento,
          periodoApuracao,
          regimeApuracao: 'COMPETENCIA',
          receitaPaCompetenciaCents: receitaCompetenciaCents,
          retificadora: Boolean(body.retificadora),
          atividades,
          folhaSalarios12Meses: folhaSalarios,
          receitaMercadoExternoCents: Number(
            body.receita_mercado_externo_cents ?? 0
          ),
          indicadorTransmissao: false,
          confirmarTransmissaoOficial: false,
          idServicoOverride:
            typeof body.id_servico === 'string' ? body.id_servico : undefined,
        },
        fallbackCnpj
      );
      return NextResponse.json({
        ok: true,
        dryRun: true,
        idSistema: simulated.idSistema,
        idServico: simulated.idServico,
        payloadPreview: simulated.dadosObj,
      });
    }

    const config = loadSerproConfigFromEnv();
    const client = new SerproPgdasClient(config);

    if (action === 'gerar_das') {
      const res = await client.gerarDas({
        cnpjContribuinte,
        autorPedidoDocumento,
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

    if (action === 'calcular_oficial_sem_transmitir') {
      const res = await client.calcularValoresDevidosSemTransmitir({
        cnpjContribuinte,
        autorPedidoDocumento,
        periodoApuracao,
        regimeApuracao: 'COMPETENCIA',
        receitaPaCompetenciaCents: receitaCompetenciaCents,
        retificadora: Boolean(body.retificadora),
        atividades,
        folhaSalarios12Meses: folhaSalarios,
        receitaMercadoExternoCents: Number(
          body.receita_mercado_externo_cents ?? 0
        ),
        idServicoOverride:
          typeof body.id_servico === 'string' ? body.id_servico : undefined,
      });

      return NextResponse.json({
        ok: true,
        dryRun: false,
        transmitted: false,
        mensagens: res.mensagens,
        responseId: res.responseId,
        data: res.parsedDados,
      });
    }

    if (action === 'transmitir_declaracao') {
      const res = await client.transmitirDeclaracaoPgdas({
        cnpjContribuinte,
        autorPedidoDocumento,
        periodoApuracao,
        regimeApuracao: 'COMPETENCIA',
        receitaPaCompetenciaCents: receitaCompetenciaCents,
        retificadora: Boolean(body.retificadora),
        atividades,
        folhaSalarios12Meses: folhaSalarios,
        receitaMercadoExternoCents: Number(
          body.receita_mercado_externo_cents ?? 0
        ),
        valoresParaComparacao,
        indicadorComparacao: Boolean(
          valoresParaComparacao && valoresParaComparacao.length > 0
        ),
        confirmarTransmissaoOficial: body.confirmar_transmissao === true,
        idServicoOverride:
          typeof body.id_servico === 'string' ? body.id_servico : undefined,
      });

      return NextResponse.json({
        ok: true,
        dryRun: false,
        transmitted: true,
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
