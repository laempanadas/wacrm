const NUMERO_WHATSAPP = "551126690644";
const CRM_CARDAPIO_API_URL =
  (typeof window !== "undefined" && window.LA_EMPANADAS_CRM_API_URL) ||
  "https://wacrm-eta-ten.vercel.app/api/public/cardapio";
const IMAGEM_FALLBACK = "/assets/js/img/placeholder-produto.svg";
const STORAGE_KEY_CART = "la_empanadas_cart_v1";
const STORAGE_KEY_CLIENTE = "la_empanadas_cliente_v1";

// Horário de funcionamento por dia da semana (0 = domingo), em horas de Brasília
const HORARIOS_FUNCIONAMENTO = {
  0: [18, 23],
  1: [18, 22],
  2: [18, 22],
  3: [18, 22],
  4: [18, 22],
  5: [18, 23],
  6: [18, 23]
};

let cardapioOriginal = {
  lojaAberta: true,
  motivoPausa: null,
  categorias: [],
  itens: []
};
let ultimoRefreshCardapioMs = 0;
let carrinhoState = {};
let carrinhoCombos = [];
let categoriaAtiva = "todos";
let termoBuscaAtivo = "";
let comboConfiguracaoAtiva = null;
let comboSaboresContagem = {};
let modoEntregaAtivo = "delivery";

const QUANTIDADES_COMBO = Object.freeze({
  combo_coca: 4,
  combo_quatro: 4,
  combo_quatro_ovomaltine: 4,
  combo_quatro_cheesecake: 4,
  combo_familia: 8
});

document.addEventListener("DOMContentLoaded", async () => {
  restaurarCarrinhoLocal();
  configurarEventosDelegados();
  configurarAutocompleteEndereco();
  configurarFallbackImagens();
  atualizarStatusFuncionamento();
  setInterval(atualizarStatusFuncionamento, 60000);
  preencherAnoAtual();
  habilitarArrastarComMouse("categorias-container");
  iniciarAutoplayCarrossel();

  await atualizarCardapioEmTempoReal();
  restaurarDadosCliente();

  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && Date.now() - ultimoRefreshCardapioMs > 12000) {
        void atualizarCardapioEmTempoReal();
      }
    });
  }
  if (typeof setInterval === "function") {
    setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) {
        void atualizarCardapioEmTempoReal();
      }
    }, 45000);
  }

  if (window.lucide) {
    window.lucide.createIcons();
  }
});

function lojaPausadaPeloCrm() {
  return Boolean(cardapioOriginal && cardapioOriginal.lojaAberta === false);
}

function obterMotivoPausaCrm() {
  return (
    (cardapioOriginal && cardapioOriginal.motivoPausa) ||
    "Pedidos pausados no momento. Voltamos em breve!"
  );
}

function itemEstaDisponivel(item) {
  if (!item) return false;
  if (lojaPausadaPeloCrm()) return false;
  return item.disponivel !== false && item.disponivelCadastro !== false;
}

async function atualizarCardapioEmTempoReal() {
  ultimoRefreshCardapioMs = Date.now();
  await carregarCardapio();
  sincronizarDomCardapioComCrm();
  sincronizarCarrinhoComCatalogo();
  atualizarStatusFuncionamento();
  atualizarBannerPausaCrm();
  atualizarRotulosCombos();
  sincronizarTodosControlesCards();
  filtrarCardapio();
  atualizarIndicadores();
}

function normalizarTexto(texto) {
  return String(texto || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function resolverCaminhoImagem(caminho) {
  if (!caminho) return IMAGEM_FALLBACK;
  if (caminho.startsWith("http://") || caminho.startsWith("https://") || caminho.startsWith("/")) {
    return caminho;
  }
  return `/${caminho}`;
}

function salvarCarrinhoLocal() {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(
        STORAGE_KEY_CART,
        JSON.stringify({
          itens: carrinhoState,
          combos: carrinhoCombos
        })
      );
    }
  } catch (_) {
    // Ambiente sem storage disponível
  }
}

function restaurarCarrinhoLocal() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const salvo = window.localStorage.getItem(STORAGE_KEY_CART);
    if (!salvo) return;
    const dados = JSON.parse(salvo);
    if (dados && typeof dados === "object") {
      if (dados.itens && typeof dados.itens === "object") {
        carrinhoState = { ...dados.itens };
      }
      if (Array.isArray(dados.combos)) {
        carrinhoCombos = dados.combos.filter(
          (c) => c && typeof c.id === "string" && Array.isArray(c.sabores) && Number(c.quantidade) > 0
        );
      }
    }
  } catch (_) {
    // Ignora dados corrompidos
  }
}

function sincronizarCarrinhoComCatalogo() {
  if (!Array.isArray(cardapioOriginal.itens) || cardapioOriginal.itens.length === 0) return;
  const idsDisponiveis = new Set(
    cardapioOriginal.itens
      .filter((item) => itemEstaDisponivel(item))
      .map((item) => item.id)
  );

  Object.keys(carrinhoState).forEach((id) => {
    if (!idsDisponiveis.has(id) || !(carrinhoState[id] > 0)) {
      delete carrinhoState[id];
    }
  });

  carrinhoCombos = carrinhoCombos.filter(
    (combo) =>
      idsDisponiveis.has(combo.id) &&
      validarSaboresCombo(combo.id, combo.sabores) &&
      combo.quantidade > 0
  );
  salvarCarrinhoLocal();
}

function sincronizarTodosControlesCards() {
  if (!document.querySelectorAll) return;
  document.querySelectorAll("[data-item-id]").forEach((el) => {
    const id = el.getAttribute("data-item-id");
    if (id) {
      atualizarControleItemIndividual(id);
    }
  });
}

function restaurarDadosCliente() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const salvo = window.localStorage.getItem(STORAGE_KEY_CLIENTE);
    if (!salvo) return;
    const dados = JSON.parse(salvo);
    const inputNome = document.getElementById("nome-cliente");
    const inputEndereco = document.getElementById("endereco-cliente");
    const inputComplemento = document.getElementById("complemento-cliente");
    if (inputNome && dados?.nome && !inputNome.value) {
      inputNome.value = dados.nome;
    }
    if (inputEndereco && dados?.endereco && !inputEndereco.value) {
      inputEndereco.value = dados.endereco;
    }
    if (inputComplemento && dados?.complemento && !inputComplemento.value) {
      inputComplemento.value = dados.complemento;
    }
  } catch (_) {}
}

function salvarDadosCliente(nome, endereco = "", complemento = "") {
  try {
    if (typeof window !== "undefined" && window.localStorage && nome) {
      const registro = { nome };
      if (endereco && modoEntregaAtivo === "delivery") registro.endereco = endereco;
      if (complemento) registro.complemento = complemento;
      window.localStorage.setItem(STORAGE_KEY_CLIENTE, JSON.stringify(registro));
    }
  } catch (_) {}
}

function obterQuantidadeSaboresCombo(comboId) {
  const itemCrm = Array.isArray(cardapioOriginal.itens)
    ? cardapioOriginal.itens.find((produto) => produto.id === comboId)
    : null;
  if (itemCrm && Number.isInteger(itemCrm.comboQtdSabores) && itemCrm.comboQtdSabores > 0) {
    return itemCrm.comboQtdSabores;
  }
  return QUANTIDADES_COMBO[comboId] || 0;
}

function escaparHtml(valor) {
  return String(valor).replace(/[&<>"']/g, (caractere) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[caractere]);
}

function obterSaboresPermitidosCombo() {
  return [...new Set(cardapioOriginal.itens
    .filter(
      (item) =>
        (item.categoriaId === "salgada" || item.categoriaId === "doce") &&
        itemEstaDisponivel(item)
    )
    .map((item) => item.id))];
}

function validarSaboresCombo(comboId, sabores) {
  const quantidade = obterQuantidadeSaboresCombo(comboId);
  const permitidos = new Set(obterSaboresPermitidosCombo());

  return quantidade > 0
    && Array.isArray(sabores)
    && sabores.length === quantidade
    && sabores.every((sabor) => permitidos.has(sabor));
}

function atualizarRotulosCombos() {
  document.querySelectorAll?.('[data-action="add"][data-id]').forEach((botao) => {
    if (obterQuantidadeSaboresCombo(botao.dataset.id) > 0) {
      botao.innerHTML = `
        <span>Escolher sabores</span>
        <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
      `;
    }
  });
}

function obterListaSaboresEscolhidosCombo() {
  const lista = [];
  Object.entries(comboSaboresContagem).forEach(([id, qtd]) => {
    for (let i = 0; i < qtd; i += 1) {
      lista.push(id);
    }
  });
  return lista;
}

function renderizarItensConfiguradorCombo(combo) {
  const lista = document.getElementById("combo-sabores-lista");
  if (!lista || !combo) return;

  const limite = obterQuantidadeSaboresCombo(combo.id);
  const totalEscolhido = obterListaSaboresEscolhidosCombo().length;
  const limiteAtingido = totalEscolhido >= limite;

  const permitidos = obterSaboresPermitidosCombo()
    .map((id) => cardapioOriginal.itens.find((produto) => produto.id === id))
    .filter(Boolean);

  const salgadas = permitidos.filter((item) => item.categoriaId === "salgada");
  const doces = permitidos.filter((item) => item.categoriaId === "doce");

  const renderGrupo = (titulo, itens) => {
    if (itens.length === 0) return "";
    return `
      <div class="space-y-2.5">
        <div class="flex items-center justify-between px-1">
          <h3 class="text-xs font-extrabold uppercase tracking-wider text-espresso-500">${escaparHtml(titulo)}</h3>
          <span class="text-[11px] font-medium text-espresso-500">${itens.length} opções</span>
        </div>
        <div class="space-y-2">
          ${itens.map((item) => {
            const qtd = comboSaboresContagem[item.id] || 0;
            const selecionado = qtd > 0;
            return `
              <div class="flex items-center gap-3 p-2.5 rounded-2xl border transition-colors ${
                selecionado
                  ? "bg-brand-50/70 border-brand-200"
                  : "bg-white border-espresso-200/80 hover:border-espresso-200"
              }">
                <img
                  src="${escaparHtml(resolverCaminhoImagem(item.imagem))}"
                  alt="${escaparHtml(item.nome)}"
                  width="56"
                  height="56"
                  class="photo-thumb w-14 h-14 rounded-[10px] object-cover shrink-0 bg-espresso-100"
                  loading="lazy"
                >
                <div class="flex-1 min-w-0">
                  <p class="font-bold text-sm text-espresso-900 leading-snug">${escaparHtml(item.nome.replace(/^Empanada (de )?/i, ""))}</p>
                  <p class="text-xs text-espresso-500 line-clamp-1 mt-0.5">${escaparHtml(item.descricao)}</p>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-combo-step="remove"
                    data-sabor-id="${escaparHtml(item.id)}"
                    class="qty-btn qty-btn-minus ${qtd === 0 ? "opacity-35 pointer-events-none" : ""}"
                    aria-label="Remover ${escaparHtml(item.nome)}"
                    ${qtd === 0 ? "disabled" : ""}
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M5 12h14"/></svg>
                  </button>
                  <span class="w-6 text-center font-extrabold text-sm tabular-nums ${selecionado ? "text-brand-600" : "text-espresso-500"}">${qtd}</span>
                  <button
                    type="button"
                    data-combo-step="add"
                    data-sabor-id="${escaparHtml(item.id)}"
                    class="qty-btn qty-btn-plus"
                    aria-label="Adicionar ${escaparHtml(item.nome)}"
                    ${limiteAtingido ? "disabled" : ""}
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
                  </button>
                </div>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    `;
  };

  lista.innerHTML = `
    ${renderGrupo("Empanadas Salgadas", salgadas)}
    ${renderGrupo("Empanadas Doces", doces)}
  `;
}

function abrirConfiguradorCombo(comboId) {
  const modal = document.getElementById("modal_configurador_combo");
  const lista = document.getElementById("combo-sabores-lista");
  const titulo = document.getElementById("combo-config-titulo");
  const subtitulo = document.getElementById("combo-config-subtitulo");
  const foto = document.getElementById("combo-config-foto");
  const quantidade = obterQuantidadeSaboresCombo(comboId);
  const combo = cardapioOriginal.itens.find((item) => item.id === comboId);

  if (!modal || !lista || !titulo || !combo || !quantidade) return;
  if (!itemEstaDisponivel(combo)) {
    avisarIndisponibilidade(combo);
    return;
  }

  comboConfiguracaoAtiva = comboId;
  comboSaboresContagem = {};

  titulo.textContent = combo.nome;
  if (subtitulo) {
    subtitulo.textContent = `Escolha ${quantidade} empanadas (${formatarPreco(combo.preco)}) • Pode repetir sabores`;
  }
  if (foto) {
    foto.src = resolverCaminhoImagem(combo.imagem);
    foto.alt = combo.nome;
  }

  renderizarItensConfiguradorCombo(combo);
  atualizarResumoCombo();

  if (!modal.open) modal.showModal();
}

function atualizarResumoCombo() {
  const form = document.getElementById("combo-config-form");
  const contador = document.getElementById("combo-config-contador");
  const barra = document.getElementById("combo-progress-bar");
  const btnLimpar = document.getElementById("btn-limpar-combo");
  const submit = form?.querySelector('button[type="submit"]');
  const combo = cardapioOriginal.itens.find((item) => item.id === comboConfiguracaoAtiva);

  const selects = form ? [...form.querySelectorAll("[data-combo-sabor]")] : [];
  let total = obterQuantidadeSaboresCombo(comboConfiguracaoAtiva);
  let escolhidas = 0;

  if (selects.length > 0) {
    total = selects.length;
    escolhidas = selects.map((s) => s.value).filter(Boolean).length;
  } else {
    escolhidas = obterListaSaboresEscolhidosCombo().length;
  }

  const completo = total > 0 && escolhidas === total;
  const percentual = total > 0 ? Math.min(100, Math.round((escolhidas / total) * 100)) : 0;

  if (contador) {
    contador.textContent = `${escolhidas} de ${total} escolhidas`;
    contador.classList.toggle("text-emerald-700", completo);
    contador.classList.toggle("text-brand-600", !completo);
  }

  if (barra) {
    barra.style.width = `${percentual}%`;
    barra.classList.toggle("bg-emerald-600", completo);
    barra.classList.toggle("bg-brand-500", !completo);
  }

  if (btnLimpar) {
    btnLimpar.hidden = escolhidas === 0;
  }

  if (submit) {
    submit.disabled = !completo;
    if (combo) {
      const faltam = Math.max(0, total - escolhidas);
      submit.textContent = completo
        ? `Adicionar combo ao pedido • ${formatarPreco(combo.preco)}`
        : `Escolha mais ${faltam} ${faltam === 1 ? "empanada" : "empanadas"}`;
    }
  }
}

function adicionarComboConfigurado(comboId, sabores) {
  if (!validarSaboresCombo(comboId, sabores)) return;

  const chaveSabores = sabores.slice().sort().join("|");
  const existente = carrinhoCombos.find(
    (combo) => combo.id === comboId && combo.sabores.slice().sort().join("|") === chaveSabores
  );
  if (existente) {
    existente.quantidade += 1;
  } else {
    carrinhoCombos.push({ id: comboId, sabores: [...sabores], quantidade: 1 });
  }

  const itemCombo = cardapioOriginal.itens.find((p) => p.id === comboId);
  if (itemCombo && typeof window !== "undefined") {
    if (typeof window.fbq === "function") {
      window.fbq("track", "AddToCart", {
        content_ids: [itemCombo.id],
        content_type: "product",
        value: itemCombo.preco,
        currency: "BRL"
      });
    }
    if (window.Swal) {
      window.Swal.mixin({
        toast: true,
        position: "top-end",
        showConfirmButton: false,
        timer: 1600,
        timerProgressBar: false
      }).fire({
        icon: "success",
        title: `${itemCombo.nome} adicionado!`
      });
    }
  }

  salvarCarrinhoLocal();
  atualizarIndicadores();
}

function alterarQuantidadeCombo(indice, delta) {
  const combo = carrinhoCombos[indice];
  if (!combo) return;

  combo.quantidade += delta;
  if (combo.quantidade <= 0) carrinhoCombos.splice(indice, 1);

  salvarCarrinhoLocal();
  atualizarIndicadores();
  if (document.getElementById("modal_carrinho")?.open) abrirCarrinho();
}

function avisarIndisponibilidade(item) {
  if (typeof window === "undefined" || !window.Swal) return;
  if (lojaPausadaPeloCrm()) {
    window.Swal.fire({
      icon: "info",
      title: "Pedidos temporariamente pausados",
      text: obterMotivoPausaCrm(),
      confirmButtonColor: "#B83B24"
    });
    return;
  }
  window.Swal.mixin({
    toast: true,
    position: "top-end",
    showConfirmButton: false,
    timer: 2200
  }).fire({
    icon: "warning",
    title: `${item?.nome || "Este item"} está esgotado hoje.`
  });
}

function reconciliarCatalogoComDomSite(dados) {
  if (!dados || !Array.isArray(dados.itens)) {
    return {
      lojaAberta: true,
      motivoPausa: null,
      categorias: [],
      itens: []
    };
  }

  const lojaAberta = dados.lojaAberta !== false;
  const motivoPausa = dados.motivoPausa || null;

  // No HTML do site laempanadas.com.br, o card "Empanada Bacon Cheeseburger" usa
  // data-item-id="emp_hamburguer" (sem um segundo card emp_Bacon Cheeseburger).
  // Unificamos a disponibilidade dos dois SKUs equivalentes nesse card sem duplicá-lo.
  const temCardBaconSeparado =
    typeof document !== "undefined" &&
    typeof document.querySelector === "function" &&
    Boolean(document.querySelector('[data-item-id="emp_Bacon Cheeseburger"]'));

  let itens = dados.itens.map((item) => ({ ...item }));
  if (!temCardBaconSeparado) {
    const itemBacon = itens.find((i) => i.id === "emp_Bacon Cheeseburger");
    const itemHamb = itens.find((i) => i.id === "emp_hamburguer");
    if (itemBacon && itemHamb) {
      const cadastroAtivo =
        itemBacon.disponivelCadastro !== false &&
        itemHamb.disponivelCadastro !== false &&
        itemBacon.disponivel !== false &&
        itemHamb.disponivel !== false;
      itemHamb.disponivelCadastro = cadastroAtivo;
      itemHamb.disponivel = lojaAberta && cadastroAtivo;
      itemHamb.preco = itemBacon.preco;
      itens = itens.filter((i) => i.id !== "emp_Bacon Cheeseburger");
    }
  }

  return {
    ...dados,
    lojaAberta,
    motivoPausa,
    itens
  };
}

function atualizarBannerPausaCrm() {
  if (typeof document === "undefined" || !document.getElementById) return;
  const grid = document.getElementById("cardapio-grid");
  const mainEl = document.querySelector?.("main");
  const targetParent = grid?.parentNode || mainEl;
  if (!targetParent) return;

  let banner = document.getElementById("aviso-loja-pausada-crm");
  if (!lojaPausadaPeloCrm()) {
    if (banner && banner.remove) banner.remove();
    return;
  }

  if (!banner && document.createElement) {
    banner = document.createElement("div");
    banner.id = "aviso-loja-pausada-crm";
    banner.setAttribute?.("role", "status");
    banner.className =
      "mb-5 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3.5 text-amber-950 shadow-sm flex items-start gap-3";
    if (grid && grid.parentNode === targetParent && targetParent.insertBefore) {
      targetParent.insertBefore(banner, grid);
    } else if (targetParent.prepend) {
      targetParent.prepend(banner);
    }
  }

  if (banner) {
    banner.innerHTML = `
      <span class="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-200 text-amber-900 font-extrabold text-xs">⏸</span>
      <div class="min-w-0">
        <p class="font-extrabold text-sm text-amber-950">Pedidos temporariamente pausados</p>
        <p class="text-xs text-amber-900 mt-0.5 leading-relaxed">${escaparHtml(obterMotivoPausaCrm())}</p>
      </div>
    `;
  }
}

function sincronizarDomCardapioComCrm() {
  if (typeof document === "undefined" || !document.getElementById || !Array.isArray(cardapioOriginal.itens)) return;
  const grid = document.getElementById("cardapio-grid");
  if (!grid || !grid.querySelectorAll || !grid.querySelector) return;

  const itensPorId = new Map(cardapioOriginal.itens.map((item) => [item.id, item]));

  // 1) Atualiza cards estáticos existentes e oculta itens arquivados/excluídos no CRM
  grid.querySelectorAll("[data-item-id]").forEach((ctrl) => {
    const id = ctrl.getAttribute("data-item-id");
    const card = ctrl.closest?.("article.menu-card");
    if (!id || !card) return;

    const item = itensPorId.get(id);
    if (!item) {
      if (card.dataset) card.dataset.removidoCrm = "true";
      card.hidden = true;
      return;
    }

    if (card.dataset) delete card.dataset.removidoCrm;
    const disponivel = itemEstaDisponivel(item);
    card.classList?.toggle("opacity-60", !disponivel);

    const precoSpan = ctrl.parentElement?.querySelector?.(".tabular-nums");
    if (precoSpan) {
      precoSpan.textContent = formatarPreco(item.preco);
    }
    const descP = card.querySelector?.("p.line-clamp-2");
    if (descP && item.descricao) {
      descP.textContent = item.descricao;
    }
    const imgEl = card.querySelector?.("img.food-image");
    if (imgEl && item.imagem && item.imagem.startsWith("http") && !item.imagem.includes("/assets/js/img/")) {
      imgEl.src = item.imagem;
    }
  });

  // 2) Injeta dinamicamente produtos novos cadastrados no CRM que ainda não estão no HTML estático
  if (!document.createElement) return;
  cardapioOriginal.itens.forEach((item) => {
    const idSeguro = String(item.id).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    if (grid.querySelector(`[data-item-id="${idSeguro}"]`)) {
      return;
    }

    const secao = grid.querySelector(`[data-secao-categoria="${item.categoriaId}"]`);
    const article = document.createElement("article");
    const ehCombo = obterQuantidadeSaboresCombo(item.id) > 0;
    article.className = `menu-card ${ehCombo ? "menu-card-combo " : ""}flex flex-row md:flex-col`;
    article.dataset.categoria = item.categoriaId || "salgada";
    article.dataset.precoRef = `R$ ${Number(item.preco).toFixed(2)}`;
    article.innerHTML = `
      <figure class="relative shrink-0 w-24 min-[380px]:w-28 sm:w-36 md:w-full aspect-square md:aspect-[4/3] overflow-hidden bg-espresso-100">
        <img src="${escaparHtml(resolverCaminhoImagem(item.imagem))}" alt="${escaparHtml(item.nome)}" width="400" height="300" class="food-image object-cover w-full h-full" loading="lazy" decoding="async">
      </figure>
      <div class="p-3.5 sm:p-4 flex-1 min-w-0 flex flex-col justify-between gap-3">
        <div>
          <h3 class="font-bold text-espresso-950 text-sm sm:text-base leading-snug">${escaparHtml(item.nome)}</h3>
          <p class="text-xs text-espresso-600 mt-1 line-clamp-2 leading-relaxed">${escaparHtml(item.descricao || item.nome)}</p>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-2 mt-auto pt-1">
          <span class="text-lg font-extrabold text-espresso-950 tabular-nums">${formatarPreco(item.preco)}</span>
          <div class="flex items-center gap-2" data-item-id="${escaparHtml(item.id)}"></div>
        </div>
      </div>
    `;

    if (secao && secao.insertAdjacentElement) {
      let cursor = secao.nextElementSibling;
      let ultimoDaCategoria = secao;
      while (cursor && !cursor.hasAttribute("data-secao-categoria")) {
        if (cursor.dataset?.categoria === item.categoriaId) {
          ultimoDaCategoria = cursor;
        }
        cursor = cursor.nextElementSibling;
      }
      ultimoDaCategoria.insertAdjacentElement("afterend", article);
    } else if (grid.appendChild) {
      grid.appendChild(article);
    }
  });
}

async function carregarCardapio() {
  try {
    try {
      const controlador =
        typeof AbortController !== "undefined" && typeof setTimeout === "function"
          ? new AbortController()
          : null;
      const timer =
        controlador && typeof setTimeout === "function"
          ? setTimeout(() => controlador.abort(), 6000)
          : null;
      try {
        const crmResp = await fetch(
          CRM_CARDAPIO_API_URL,
          controlador ? { cache: "no-store", signal: controlador.signal } : { cache: "no-store" }
        );
        if (crmResp && crmResp.ok) {
          const dadosCrm = await crmResp.json();
          if (dadosCrm && Array.isArray(dadosCrm.itens) && dadosCrm.itens.length > 0) {
            cardapioOriginal = reconciliarCatalogoComDomSite(dadosCrm);
            return;
          }
        }
      } finally {
        if (timer && typeof clearTimeout === "function") clearTimeout(timer);
      }
    } catch (_) {
      // Fallback imediato para /assets/js/cardapio.json caso a API remota oscile
    }

    const response = await fetch("/assets/js/cardapio.json");

    if (!response.ok) {
      throw new Error(`Falha ao carregar cardápio: ${response.status}`);
    }

    cardapioOriginal = reconciliarCatalogoComDomSite(await response.json());
  } catch (error) {
    console.error("Erro de carregamento do cardápio:", error);

    if (typeof window !== "undefined" && window.Swal && (!cardapioOriginal.itens || cardapioOriginal.itens.length === 0)) {
      window.Swal.fire({
        icon: "error",
        title: "Ops!",
        text: "Não foi possível conectar o carrinho ao cardápio. Recarregue a página ou fale conosco pelo WhatsApp.",
        confirmButtonColor: "#B83B24"
      });
    }
  }
}

function definirModoEntrega(modo) {
  modoEntregaAtivo = modo === "retirada" ? "retirada" : "delivery";

  document.querySelectorAll?.("[data-modo-entrega]").forEach((botao) => {
    const ativo = botao.dataset.modoEntrega === modoEntregaAtivo;
    botao.setAttribute("aria-pressed", ativo ? "true" : "false");
    botao.classList.toggle("bg-espresso-900", ativo);
    botao.classList.toggle("text-white", ativo);
    botao.classList.toggle("shadow-sm", ativo);
    botao.classList.toggle("text-espresso-700", !ativo);
    botao.classList.toggle("bg-transparent", !ativo);
  });

  const blocoDelivery = document.getElementById("bloco-endereco-delivery");
  const blocoRetirada = document.getElementById("bloco-endereco-retirada");
  const campoEndereco = document.getElementById("endereco-cliente");

  if (blocoDelivery) blocoDelivery.hidden = modoEntregaAtivo !== "delivery";
  if (blocoRetirada) blocoRetirada.hidden = modoEntregaAtivo !== "retirada";

  if (campoEndereco && campoEndereco.tagName === "INPUT") {
    campoEndereco.required = modoEntregaAtivo === "delivery";
  }
}

function obterValorEnderecoCheckout() {
  if (modoEntregaAtivo === "retirada") {
    return "Retirada no balcão (R. Marina, 474 - Campestre, Santo André)";
  }
  const el = document.getElementById("endereco-cliente");
  if (!el) return "";

  let valor = "";
  if (typeof el.value === "string" && el.value.trim()) {
    valor = el.value.trim();
  } else if (el.dataset?.formattedAddress) {
    valor = el.dataset.formattedAddress.trim();
  } else {
    const interno = el.querySelector?.("input") || el.shadowRoot?.querySelector?.("input");
    if (interno && typeof interno.value === "string") {
      valor = interno.value.trim();
    }
  }
  return valor
    .replace(/,\s*-\s*/g, " - ")
    .replace(/,\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function configurarEventosDelegados() {
  const categorias = document.getElementById("categorias-container");

  if (categorias) {
    categorias.addEventListener("click", (event) => {
      const botao = event.target.closest("[data-categoria-filtro]");

      if (!botao) return;

      categoriaAtiva = botao.dataset.categoriaFiltro;
      atualizarEstiloBotoesCategoria();
      filtrarCardapio();
    });
  }

  const inputBusca = document.getElementById("busca-cardapio");
  const btnLimparBusca = document.getElementById("limpar-busca-cardapio");
  const btnResetarFiltros = document.getElementById("btn-resetar-filtros");

  if (inputBusca) {
    inputBusca.addEventListener("input", () => {
      termoBuscaAtivo = inputBusca.value.trim();
      if (btnLimparBusca) btnLimparBusca.hidden = termoBuscaAtivo.length === 0;
      filtrarCardapio();
    });
  }

  if (btnLimparBusca && inputBusca) {
    btnLimparBusca.addEventListener("click", () => {
      inputBusca.value = "";
      termoBuscaAtivo = "";
      btnLimparBusca.hidden = true;
      filtrarCardapio();
      inputBusca.focus();
    });
  }

  if (btnResetarFiltros) {
    btnResetarFiltros.addEventListener("click", () => {
      categoriaAtiva = "todos";
      termoBuscaAtivo = "";
      if (inputBusca) inputBusca.value = "";
      if (btnLimparBusca) btnLimparBusca.hidden = true;
      atualizarEstiloBotoesCategoria();
      filtrarCardapio();
    });
  }

  const cardapioGrid = document.getElementById("cardapio-grid") || document.querySelector("main");

  if (cardapioGrid) {
    cardapioGrid.addEventListener("click", (event) => {
      const botao = event.target.closest("[data-action][data-id]");

      if (!botao) return;

      const id = botao.dataset.id;

      if (botao.dataset.action === "add" && obterQuantidadeSaboresCombo(id) > 0) {
        abrirConfiguradorCombo(id);
        return;
      }

      const delta = botao.dataset.action === "add" ? 1 : -1;

      alterarQuantidade(id, delta);
    });
  }

  // Atalhos visuais do hero para sabores ou combos
  const heroQuickTriggers = document.getElementById("hero-sabores-destaque");
  if (heroQuickTriggers) {
    heroQuickTriggers.addEventListener("click", (event) => {
      const trigger = event.target.closest("[data-quick-add]");
      if (!trigger) return;
      const id = trigger.dataset.quickAdd;
      if (!id) return;
      const itemAlvo = cardapioOriginal.itens.find((p) => p.id === id);
      if (!itemEstaDisponivel(itemAlvo)) {
        avisarIndisponibilidade(itemAlvo);
        return;
      }
      if (obterQuantidadeSaboresCombo(id) > 0) {
        abrirConfiguradorCombo(id);
      } else {
        alterarQuantidade(id, 1);
      }
    });
  }

  // Navegação suave do carrossel sem pular a rolagem vertical da página
  const carouselTrack = document.getElementById("carousel-track");
  if (carouselTrack) {
    carouselTrack.addEventListener("click", (event) => {
      const seta = event.target.closest('a[href^="#slide"]');
      if (!seta) return;
      const alvoId = seta.getAttribute("href")?.slice(1);
      const slide = alvoId ? document.getElementById(alvoId) : null;
      if (slide) {
        event.preventDefault();
        carouselTrack.scrollTo({
          left: slide.offsetLeft,
          behavior: "smooth"
        });
      }
    });
  }

  const btnAbrirCarrinho = document.getElementById("btn-abrir-carrinho");
  if (btnAbrirCarrinho) {
    btnAbrirCarrinho.addEventListener("click", abrirCarrinho);
  }

  const btnBottomBar = document.getElementById("btn-bottombar-carrinho");
  if (btnBottomBar) {
    btnBottomBar.addEventListener("click", abrirCarrinho);
  }

  const btnFecharCarrinho = document.getElementById("btn-fechar-carrinho");
  if (btnFecharCarrinho) {
    btnFecharCarrinho.addEventListener("click", fecharCarrinho);
  }

  const modalCarrinho = document.getElementById("modal_carrinho");
  if (modalCarrinho) {
    modalCarrinho.addEventListener("click", (event) => {
      if (event.target === modalCarrinho) {
        fecharCarrinho();
      }
      const btnModo = event.target.closest?.("[data-modo-entrega]");
      if (btnModo) {
        definirModoEntrega(btnModo.dataset.modoEntrega);
      }
    });
  }

  const formCheckout = document.getElementById("checkout-form");

  if (formCheckout) {
    formCheckout.addEventListener("submit", (event) => {
      event.preventDefault();

      if (lojaPausadaPeloCrm()) {
        avisarIndisponibilidade(null);
        return;
      }

      const nome = document.getElementById("nome-cliente")?.value.trim() || "";
      const endereco = obterValorEnderecoCheckout();
      const complemento = document.getElementById("complemento-cliente")?.value.trim() || "";
      const pagamento = document.getElementById("pagamento-cliente")?.value || "Pix";

      if (modoEntregaAtivo === "delivery" && !endereco) {
        const avisoEndereco = document.getElementById("erro-endereco-cliente");
        if (avisoEndereco) avisoEndereco.hidden = false;
        document.getElementById("endereco-cliente")?.focus?.();
        return;
      }

      const avisoEndereco = document.getElementById("erro-endereco-cliente");
      if (avisoEndereco) avisoEndereco.hidden = true;

      salvarDadosCliente(nome, endereco, complemento);
      const enderecoCompleto = complemento
        ? `${endereco} (${complemento})`
        : endereco;

      enviarPedidoParaWhatsApp(nome, enderecoCompleto, pagamento);
    });
  }

  const formCombo = document.getElementById("combo-config-form");
  if (formCombo) {
    formCombo.addEventListener("change", atualizarResumoCombo);

    formCombo.addEventListener("click", (event) => {
      const stepBtn = event.target.closest?.("[data-combo-step][data-sabor-id]");
      if (!stepBtn || !comboConfiguracaoAtiva) return;

      const saborId = stepBtn.dataset.saborId;
      const limite = obterQuantidadeSaboresCombo(comboConfiguracaoAtiva);
      const totalAtual = obterListaSaboresEscolhidosCombo().length;
      const atualSabor = comboSaboresContagem[saborId] || 0;

      if (stepBtn.dataset.comboStep === "add") {
        if (totalAtual >= limite) return;
        comboSaboresContagem[saborId] = atualSabor + 1;
      } else if (atualSabor > 0) {
        comboSaboresContagem[saborId] = atualSabor - 1;
        if (comboSaboresContagem[saborId] <= 0) {
          delete comboSaboresContagem[saborId];
        }
      }

      const combo = cardapioOriginal.itens.find((item) => item.id === comboConfiguracaoAtiva);
      renderizarItensConfiguradorCombo(combo);
      atualizarResumoCombo();
    });

    formCombo.addEventListener("submit", (event) => {
      event.preventDefault();
      const selects = [...formCombo.querySelectorAll("[data-combo-sabor]")];
      const sabores = selects.length > 0
        ? selects.map((select) => select.value)
        : obterListaSaboresEscolhidosCombo();

      if (!comboConfiguracaoAtiva || !validarSaboresCombo(comboConfiguracaoAtiva, sabores)) return;

      adicionarComboConfigurado(comboConfiguracaoAtiva, sabores);
      document.getElementById("modal_configurador_combo")?.close();
      comboConfiguracaoAtiva = null;
      comboSaboresContagem = {};
    });
  }

  const btnLimparCombo = document.getElementById("btn-limpar-combo");
  if (btnLimparCombo) {
    btnLimparCombo.addEventListener("click", () => {
      if (!comboConfiguracaoAtiva) return;
      comboSaboresContagem = {};
      const combo = cardapioOriginal.itens.find((item) => item.id === comboConfiguracaoAtiva);
      renderizarItensConfiguradorCombo(combo);
      atualizarResumoCombo();
    });
  }

  const listaCarrinho = document.getElementById("carrinho-itens-lista");
  if (listaCarrinho) {
    listaCarrinho.addEventListener("click", (event) => {
      const botaoCombo = event.target.closest("[data-combo-action][data-combo-index]");
      if (botaoCombo) {
        alterarQuantidadeCombo(
          Number(botaoCombo.dataset.comboIndex),
          botaoCombo.dataset.comboAction === "add" ? 1 : -1
        );
        return;
      }

      const botaoItem = event.target.closest("[data-cart-action][data-id]");
      if (botaoItem) {
        alterarQuantidade(
          botaoItem.dataset.id,
          botaoItem.dataset.cartAction === "add" ? 1 : -1
        );
      }
    });
  }

  const upsellCarrinho = document.getElementById("carrinho-upsell");
  if (upsellCarrinho) {
    upsellCarrinho.addEventListener("click", (event) => {
      const botaoUpsell = event.target.closest("[data-upsell-id]");
      if (!botaoUpsell) return;
      alterarQuantidade(botaoUpsell.dataset.upsellId, 1);
    });
  }

  const btnCancelarCombo = document.getElementById("btn-cancelar-combo");
  if (btnCancelarCombo) {
    btnCancelarCombo.addEventListener("click", () => {
      document.getElementById("modal_configurador_combo")?.close();
      comboConfiguracaoAtiva = null;
      comboSaboresContagem = {};
    });
  }

  const modalCombo = document.getElementById("modal_configurador_combo");
  if (modalCombo) {
    modalCombo.addEventListener("click", (event) => {
      if (event.target === modalCombo) {
        modalCombo.close();
        comboConfiguracaoAtiva = null;
        comboSaboresContagem = {};
      }
    });
  }
}

function configurarFallbackImagens() {
  const aplicarFallback = (img) => {
    if (img.dataset.fallbackAplicado) return;
    img.dataset.fallbackAplicado = "true";
    img.src = IMAGEM_FALLBACK;
  };

  document.addEventListener("error", (event) => {
    const img = event.target;
    if (img instanceof HTMLImageElement && (img.closest("#cardapio-grid") || img.classList.contains("food-image"))) {
      aplicarFallback(img);
    }
  }, true);

  document.querySelectorAll?.("#cardapio-grid img, img.food-image").forEach((img) => {
    if (img.complete && img.naturalWidth === 0) {
      aplicarFallback(img);
    }
  });
}

function estaAberto(data = new Date()) {
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23"
  }).formatToParts(data);

  const valor = (tipo) => partes.find((parte) => parte.type === tipo).value;
  const dia = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(valor("weekday"));
  const horaDecimal = Number(valor("hour")) + Number(valor("minute")) / 60;
  const [abre, fecha] = HORARIOS_FUNCIONAMENTO[dia];

  return horaDecimal >= abre && horaDecimal < fecha;
}

function atualizarStatusFuncionamento() {
  const pausadoCrm = lojaPausadaPeloCrm();
  const aberto = !pausadoCrm && estaAberto();

  document.querySelectorAll?.("[data-status-funcionamento]").forEach((tag) => {
    tag.classList.toggle("bg-emerald-50", aberto);
    tag.classList.toggle("text-emerald-800", aberto);
    tag.classList.toggle("border-emerald-200", aberto);
    tag.classList.toggle("bg-amber-100", pausadoCrm);
    tag.classList.toggle("text-amber-900", pausadoCrm);
    tag.classList.toggle("border-amber-300", pausadoCrm);
    tag.classList.toggle("bg-espresso-100", !aberto && !pausadoCrm);
    tag.classList.toggle("text-espresso-700", !aberto && !pausadoCrm);
    tag.classList.toggle("border-espresso-200", !aberto && !pausadoCrm);

    const dot = tag.querySelector("[data-status-dot]");
    if (dot) {
      dot.classList.toggle("bg-emerald-600", aberto);
      dot.classList.toggle("animate-pulse", aberto);
      dot.classList.toggle("bg-amber-600", pausadoCrm);
      dot.classList.toggle("bg-espresso-500", !aberto && !pausadoCrm);
    }

    const texto = tag.querySelector("[data-status-texto]");
    if (texto) {
      texto.textContent = pausadoCrm
        ? "Pausado no momento"
        : aberto
          ? "Aberto agora"
          : "Abre às 18h";
    }
  });
}

function preencherAnoAtual() {
  document.querySelectorAll?.("[data-ano-atual]").forEach((elemento) => {
    elemento.textContent = new Date().getFullYear();
  });
}

function atualizarEstiloBotoesCategoria() {
  document.querySelectorAll("[data-categoria-filtro]").forEach((botao) => {
    const ativo = botao.dataset.categoriaFiltro === categoriaAtiva;

    botao.setAttribute("aria-pressed", ativo ? "true" : "false");
    botao.className = `cat-pill shrink-0 ${ativo ? "is-active" : ""}`.trim();
  });
}

function filtrarCardapio() {
  if (!document.querySelectorAll) return;
  const buscaNorm = normalizarTexto(termoBuscaAtivo);
  const contagemVisiveisPorCategoria = {};
  let totalVisiveis = 0;

  document.querySelectorAll("#cardapio-grid > [data-categoria]").forEach((card) => {
    if (card.dataset?.removidoCrm === "true") {
      card.hidden = true;
      return;
    }
    const categoria = card.dataset?.categoria;
    if (!categoria) return;

    const passaCategoria = categoriaAtiva === "todos" || categoria === categoriaAtiva;
    let passaBusca = true;

    if (buscaNorm) {
      const textoCard = normalizarTexto(card.textContent || "");
      passaBusca = textoCard.includes(buscaNorm);
    }

    const visivel = passaCategoria && passaBusca;
    card.hidden = !visivel;

    if (visivel) {
      contagemVisiveisPorCategoria[categoria] = (contagemVisiveisPorCategoria[categoria] || 0) + 1;
      totalVisiveis += 1;
    }
  });

  document.querySelectorAll("[data-secao-categoria]").forEach((secao) => {
    const catSecao = secao.dataset?.secaoCategoria;
    if (!catSecao) return;
    secao.hidden = !(contagemVisiveisPorCategoria[catSecao] > 0);
  });

  const estadoVazio = document.getElementById("cardapio-vazio");
  if (estadoVazio) {
    estadoVazio.hidden = totalVisiveis > 0;
  }
}

function alterarQuantidade(id, delta) {
  const item = cardapioOriginal.itens.find((produto) => produto.id === id);

  if (!item) {
    console.error("SKU não encontrado no cardápio:", id);
    return;
  }

  if (delta > 0 && !itemEstaDisponivel(item)) {
    avisarIndisponibilidade(item);
    return;
  }

  const quantidadeAtual = carrinhoState[id] || 0;
  const novaQuantidade = quantidadeAtual + delta;

  if (novaQuantidade <= 0) {
    delete carrinhoState[id];
  } else {
    carrinhoState[id] = novaQuantidade;
  }

  if (delta > 0 && typeof window !== "undefined") {
    if (typeof window.fbq === "function") {
      window.fbq("track", "AddToCart", {
        content_ids: [item.id],
        content_type: "product",
        value: item.preco,
        currency: "BRL"
      });
    }

    if (quantidadeAtual === 0 && window.Swal && !document.getElementById("modal_carrinho")?.open) {
      window.Swal.mixin({
        toast: true,
        position: "top-end",
        showConfirmButton: false,
        timer: 1400,
        timerProgressBar: false
      }).fire({
        icon: "success",
        title: `${item.nome} adicionado!`
      });
    }
  }

  salvarCarrinhoLocal();
  atualizarIndicadores();
  atualizarControleItemIndividual(id);

  if (document.getElementById("modal_carrinho")?.open) {
    abrirCarrinho();
  }
}

function atualizarControleItemIndividual(id) {
  const container = document.querySelector(`[data-item-id="${id}"]`);
  if (!container) return;

  const item = cardapioOriginal.itens.find((produto) => produto.id === id);
  const disponivel = item ? itemEstaDisponivel(item) : !lojaPausadaPeloCrm();
  const ehCombo = obterQuantidadeSaboresCombo(id) > 0;
  const quantidade = carrinhoState[id] || 0;
  const card = container.closest?.(".menu-card");
  if (card && card.classList) {
    card.classList.toggle("is-in-cart", !ehCombo && quantidade > 0 && disponivel);
    card.classList.toggle("opacity-60", !disponivel);
  }

  const ehPaginaProduto = Boolean(container.dataset?.productDetailCta);

  if (!disponivel) {
    const rotuloIndisponivel = lojaPausadaPeloCrm()
      ? "Pedidos pausados"
      : "Esgotado hoje";
    container.innerHTML = `
      <button
        type="button"
        disabled
        aria-disabled="true"
        class="${ehPaginaProduto ? "w-full py-3.5 text-base " : ""}px-3.5 py-2 rounded-full bg-espresso-100 text-espresso-500 border border-espresso-200 font-bold text-xs cursor-not-allowed select-none"
      >
        ${escaparHtml(rotuloIndisponivel)}
      </button>
    `;
    return;
  }

  if (ehCombo) {
    container.innerHTML = `
      <button
        type="button"
        data-action="add"
        data-id="${escaparHtml(id)}"
        class="btn-add-card"
      >
        <span>Escolher sabores</span>
        <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
      </button>
    `;
    return;
  }

  if (quantidade > 0) {
    container.innerHTML = `
      <div class="qty-stepper ${ehPaginaProduto ? "w-full justify-between px-1.5 py-1" : ""}">
        <button
          type="button"
          data-action="remove"
          data-id="${escaparHtml(id)}"
          class="qty-btn qty-btn-minus"
          aria-label="Remover uma unidade"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        </button>

        <span class="font-extrabold text-sm min-w-[1.75rem] text-center tabular-nums text-espresso-900" aria-label="${quantidade} itens">
          ${quantidade}
        </span>

        <button
          type="button"
          data-action="add"
          data-id="${escaparHtml(id)}"
          class="qty-btn qty-btn-plus"
          aria-label="Adicionar uma unidade"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        </button>
      </div>
    `;
  } else if (ehPaginaProduto) {
    container.innerHTML = `
      <button
        type="button"
        data-action="add"
        data-id="${escaparHtml(id)}"
        class="btn-brand w-full py-3.5 text-base"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        <span>Adicionar ao Pedido</span>
      </button>
    `;
  } else {
    container.innerHTML = `
      <button
        type="button"
        data-action="add"
        data-id="${escaparHtml(id)}"
        class="btn-add-card"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        <span>Adicionar</span>
      </button>
    `;
  }
}

function calcularTotal() {
  const totalItensAvulsos = Object.entries(carrinhoState).reduce((total, [id, quantidade]) => {
    const item = cardapioOriginal.itens.find((produto) => produto.id === id);
    return total + (item ? item.preco * quantidade : 0);
  }, 0);
  const totalCombos = carrinhoCombos.reduce((total, combo) => {
    const item = cardapioOriginal.itens.find((produto) => produto.id === combo.id);
    return total + (item ? item.preco * combo.quantidade : 0);
  }, 0);

  return totalItensAvulsos + totalCombos;
}

function totalItens() {
  const itensAvulsos = Object.values(carrinhoState).reduce((total, quantidade) => total + quantidade, 0);
  const itensCombos = carrinhoCombos.reduce((total, combo) => total + combo.quantidade, 0);
  return itensAvulsos + itensCombos;
}

function formatarPreco(valor) {
  return `R$ ${valor.toFixed(2).replace(".", ",")}`;
}

function formatarSaboresCombo(sabores) {
  const contagem = new Map();
  sabores.forEach((id) => contagem.set(id, (contagem.get(id) || 0) + 1));

  return [...contagem.entries()].map(([id, quantidade]) => {
    const item = cardapioOriginal.itens.find((produto) => produto.id === id);
    return `${quantidade}x ${item?.nome || id}`;
  }).join(", ");
}

function atualizarIndicadores() {
  const quantidadeTotal = totalItens();
  const total = calcularTotal();
  const totalFormatado = formatarPreco(total);

  const badge = document.getElementById("badge-cart");
  if (badge) {
    badge.textContent = quantidadeTotal;
    if (quantidadeTotal > 0) {
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  }

  document.querySelectorAll?.("[data-header-total]").forEach((el) => {
    el.textContent = quantidadeTotal > 0 ? totalFormatado : "Sacola";
  });

  document.querySelectorAll?.("[data-bottom-count]").forEach((el) => {
    el.textContent = `${quantidadeTotal} ${quantidadeTotal === 1 ? "item" : "itens"}`;
  });

  const bottomBar = document.getElementById("bottom-bar");
  const totalBottomBar = document.getElementById("bottom-bar-total");

  if (bottomBar && totalBottomBar) {
    totalBottomBar.textContent = totalFormatado;
    if (quantidadeTotal > 0) {
      bottomBar.classList.remove("translate-y-full");
    } else {
      bottomBar.classList.add("translate-y-full");
    }
  }

  if (document.body && document.body.classList) {
    document.body.classList.toggle("pb-24", quantidadeTotal > 0);
  }
}

function renderizarUpsellCarrinho() {
  const container = document.getElementById("carrinho-upsell");
  if (!container) return;

  if (totalItens() === 0) {
    container.hidden = true;
    container.innerHTML = "";
    return;
  }

  const temBebida = Object.keys(carrinhoState).some((id) => {
    const item = cardapioOriginal.itens.find((p) => p.id === id);
    return item && (item.categoriaId === "bebida" || item.categoriaId === "vinho");
  }) || carrinhoCombos.some((c) => c.id === "combo_coca");

  const temDoce = Object.keys(carrinhoState).some((id) => {
    const item = cardapioOriginal.itens.find((p) => p.id === id);
    return item && item.categoriaId === "doce";
  }) || carrinhoCombos.some((c) => c.id === "combo_quatro_ovomaltine" || c.id === "combo_quatro_cheesecake");

  let sugestoesIds = [];
  let tituloSugestao = "";

  if (!temBebida) {
    tituloSugestao = "Que tal uma bebida gelada para acompanhar?";
    sugestoesIds = ["beb_coca_original_350", "beb_coca_zero_350", "beb_coca_600"];
  } else if (!temDoce) {
    tituloSugestao = "Feche com uma empanada doce assada na hora:";
    sugestoesIds = ["emp_romeu", "empchocolate"];
  }

  const sugestoes = sugestoesIds
    .map((id) => cardapioOriginal.itens.find((p) => p.id === id))
    .filter((item) => item && itemEstaDisponivel(item) && !carrinhoState[item.id]);

  if (sugestoes.length === 0) {
    container.hidden = true;
    container.innerHTML = "";
    return;
  }

  container.hidden = false;
  container.innerHTML = `
    <div class="rounded-2xl bg-oven-50/80 border border-oven-100 p-3">
      <p class="text-xs font-bold text-espresso-800 mb-2">${escaparHtml(tituloSugestao)}</p>
      <div class="flex gap-2 overflow-x-auto scrollbar-none pb-0.5">
        ${sugestoes.map((item) => `
          <button
            type="button"
            data-upsell-id="${escaparHtml(item.id)}"
            class="flex items-center gap-2.5 min-h-[48px] bg-white hover:bg-brand-50/50 border border-espresso-200 hover:border-brand-200 rounded-2xl p-2 pr-3.5 shrink-0 text-left transition-colors cursor-pointer"
          >
            <img src="${escaparHtml(resolverCaminhoImagem(item.imagem))}" alt="${escaparHtml(item.nome)}" width="36" height="36" class="photo-thumb w-9 h-9 rounded-lg ${item.categoriaId === "bebida" ? "object-contain p-0.5 bg-espresso-50" : "object-cover"} shrink-0">
            <div class="min-w-0">
              <span class="block text-xs font-bold text-espresso-900 leading-tight">${escaparHtml(item.nome.replace(/^Empanada (de )?/i, ""))}</span>
              <span class="block text-[11px] font-extrabold text-brand-600 tabular-nums mt-0.5">+ ${formatarPreco(item.preco)}</span>
            </div>
          </button>
        `).join("")}
      </div>
    </div>
  `;
}

function abrirCarrinho() {
  const modal = document.getElementById("modal_carrinho");
  const lista = document.getElementById("carrinho-itens-lista");
  const totalModal = document.getElementById("modal-total");
  const secaoCheckout = document.getElementById("checkout-section-wrap");

  if (!modal || !lista || !totalModal) return;

  lista.innerHTML = "";

  if (totalItens() === 0) {
    lista.innerHTML = `
      <div class="text-center py-10 px-4">
        <div class="w-14 h-14 rounded-2xl bg-brand-50 text-brand-500 mx-auto mb-3 grid place-items-center">
          <svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
        </div>
        <p class="font-bold text-base text-espresso-900">Sua sacola está vazia</p>
        <p class="text-xs text-espresso-500 mt-1 max-w-xs mx-auto">Escolha suas empanadas assadas na hora ou monte um combo promocional.</p>
      </div>
    `;

    totalModal.textContent = "R$ 0,00";
    if (secaoCheckout) secaoCheckout.hidden = true;
    renderizarUpsellCarrinho();

    if (!modal.open) {
      modal.showModal();
    }
    return;
  }

  if (secaoCheckout) secaoCheckout.hidden = false;

  carrinhoCombos.forEach((combo, indice) => {
    const item = cardapioOriginal.itens.find((produto) => produto.id === combo.id);
    if (!item) return;

    const linha = document.createElement("div");
    linha.className = "flex items-start gap-3 bg-brand-50/55 p-3.5 rounded-2xl border border-brand-100";
    linha.innerHTML = `
      <img src="${escaparHtml(resolverCaminhoImagem(item.imagem))}" alt="${escaparHtml(item.nome)}" width="52" height="52" class="photo-thumb w-13 h-13 rounded-[10px] object-cover shrink-0 bg-white">
      <div class="flex-1 min-w-0">
        <div class="flex items-start justify-between gap-2">
          <h3 class="font-bold text-sm text-espresso-900 leading-snug">${escaparHtml(item.nome)}</h3>
          <span class="font-extrabold text-sm text-espresso-900 tabular-nums shrink-0">${formatarPreco(item.preco * combo.quantidade)}</span>
        </div>
        <p class="text-xs text-espresso-500 mt-1 leading-relaxed">${escaparHtml(formatarSaboresCombo(combo.sabores))}</p>
        <div class="flex items-center justify-between mt-2.5">
          <span class="text-[11px] font-semibold text-brand-600 uppercase tracking-wide">Combo configurado</span>
          <div class="qty-stepper">
            <button type="button" data-combo-action="remove" data-combo-index="${indice}" class="qty-btn qty-btn-minus sm:!w-9 sm:!h-9 sm:!min-w-9 sm:!min-h-9" aria-label="Remover um combo">−</button>
            <span class="text-xs font-extrabold text-espresso-900 w-6 text-center tabular-nums">${combo.quantidade}</span>
            <button type="button" data-combo-action="add" data-combo-index="${indice}" class="qty-btn qty-btn-plus sm:!w-9 sm:!h-9 sm:!min-w-9 sm:!min-h-9" aria-label="Adicionar outro combo igual">+</button>
          </div>
        </div>
      </div>
    `;
    lista.appendChild(linha);
  });

  Object.entries(carrinhoState).forEach(([id, quantidade]) => {
    const item = cardapioOriginal.itens.find((produto) => produto.id === id);
    if (!item) return;

    const linha = document.createElement("div");
    linha.className = "flex items-center gap-3 bg-espresso-50 p-3 rounded-2xl border border-espresso-200/70";
    linha.innerHTML = `
      <img src="${escaparHtml(resolverCaminhoImagem(item.imagem))}" alt="${escaparHtml(item.nome)}" width="48" height="48" class="photo-thumb w-12 h-12 rounded-[10px] ${item.categoriaId === "bebida" ? "object-contain p-1 bg-white" : "object-cover"} shrink-0">
      <div class="flex-1 min-w-0">
        <h3 class="font-bold text-sm text-espresso-900 truncate">${escaparHtml(item.nome)}</h3>
        <span class="text-xs font-semibold text-espresso-500 tabular-nums">${formatarPreco(item.preco)} un. · <strong class="text-espresso-900">${formatarPreco(item.preco * quantidade)}</strong></span>
      </div>
      <div class="qty-stepper shrink-0">
        <button type="button" data-cart-action="remove" data-id="${escaparHtml(id)}" class="qty-btn qty-btn-minus sm:!w-9 sm:!h-9 sm:!min-w-9 sm:!min-h-9" aria-label="Remover uma unidade de ${escaparHtml(item.nome)}">−</button>
        <span class="text-xs font-extrabold text-espresso-900 w-6 text-center tabular-nums">${quantidade}</span>
        <button type="button" data-cart-action="add" data-id="${escaparHtml(id)}" class="qty-btn qty-btn-plus sm:!w-9 sm:!h-9 sm:!min-w-9 sm:!min-h-9" aria-label="Adicionar uma unidade de ${escaparHtml(item.nome)}">+</button>
      </div>
    `;

    lista.appendChild(linha);
  });

  renderizarUpsellCarrinho();
  totalModal.textContent = formatarPreco(calcularTotal());

  if (!modal.open) {
    modal.showModal();
  }
}

function fecharCarrinho() {
  const modal = document.getElementById("modal_carrinho");
  if (modal?.open) {
    modal.close();
  }
}

function enviarPedidoParaWhatsApp(nome, endereco, pagamento) {
  if (totalItens() === 0) return;

  const totalPedido = calcularTotal();
  let itensTexto = "";

  carrinhoCombos.forEach((combo) => {
    const item = cardapioOriginal.itens.find((produto) => produto.id === combo.id);
    if (item) {
      itensTexto += `- ${combo.quantidade}x ${item.nome} [${combo.id}]\n  Sabores: ${formatarSaboresCombo(combo.sabores)}\n`;
    }
  });

  Object.entries(carrinhoState).forEach(([id, quantidade]) => {
    const item = cardapioOriginal.itens.find((produto) => produto.id === id);
    if (item) {
      itensTexto += `- ${quantidade}x ${item.nome} [${id}]\n`;
    }
  });

  const rotuloEntrega = modoEntregaAtivo === "retirada" ? "Retirada" : "Entregar em";

  const mensagem =
    `*LA EMPANADAS - NOVO PEDIDO* 🥟\n\n` +
    `*Cliente:* ${nome}\n` +
    `*${rotuloEntrega}:* ${endereco}\n` +
    `*Pagamento:* ${pagamento}\n\n` +
    `*Itens do Pedido:*\n${itensTexto}\n` +
    `*Total Estimado:* ${formatarPreco(totalPedido)}\n\n` +
    `_Por favor, confirme meu pedido para iniciarmos o preparo!_ ✨`;

  const linkWhatsApp =
    `https://api.whatsapp.com/send?phone=${NUMERO_WHATSAPP}&text=${encodeURIComponent(mensagem)}`;

  const novaAba = window.open(linkWhatsApp, "_blank", "noopener,noreferrer");

  if (novaAba) {
    novaAba.opener = null;
  }
}

function habilitarArrastarComMouse(idContainer) {
  const container = document.getElementById(idContainer);
  if (!container) return;

  let arrastando = false;
  let posicaoInicialX = 0;
  let scrollInicial = 0;

  container.addEventListener("mousedown", (event) => {
    arrastando = true;
    container.classList.add("cursor-grabbing");
    posicaoInicialX = event.pageX - container.offsetLeft;
    scrollInicial = container.scrollLeft;
  });

  container.addEventListener("mouseleave", () => {
    arrastando = false;
    container.classList.remove("cursor-grabbing");
  });

  container.addEventListener("mouseup", () => {
    arrastando = false;
    container.classList.remove("cursor-grabbing");
  });

  container.addEventListener("mousemove", (event) => {
    if (!arrastando) return;
    event.preventDefault();
    const posicaoAtualX = event.pageX - container.offsetLeft;
    const distancia = (posicaoAtualX - posicaoInicialX) * 1.2;
    container.scrollLeft = scrollInicial - distancia;
  });
}

function iniciarAutoplayCarrossel() {
  const track = document.getElementById("carousel-track");
  if (!track || typeof window === "undefined" || !window.matchMedia) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  let slideAtivo = 1;
  const totalSlides = 2;

  setInterval(() => {
    if (document.hidden) return;

    slideAtivo = slideAtivo === totalSlides ? 1 : slideAtivo + 1;
    const slide = document.getElementById(`slide${slideAtivo}`);

    if (slide) {
      track.scrollTo({
        left: slide.offsetLeft,
        behavior: "smooth"
      });
    }
  }, 5500);
}

const SANTO_ANDRE_CENTRO = Object.freeze({ lat: -23.647352, lng: -46.545892 });
const CIDADES_ABC_PRIORIDADE = Object.freeze([
  { uf: "SP", busca: "Santo Andre", nome: "Santo André" },
  { uf: "SP", busca: "Sao Caetano do Sul", nome: "São Caetano do Sul" },
  { uf: "SP", busca: "Sao Bernardo do Campo", nome: "São Bernardo do Campo" }
]);

let googlePlacesServiceCache = null;
let googlePlacesLibCarregada = false;

async function garantirBibliotecaGooglePlaces() {
  if (typeof window !== "undefined" && window.__gmapsAuthFailed) return false;
  if (typeof google === "undefined" || !google.maps) return false;

  if (google.maps.places) {
    googlePlacesLibCarregada = true;
    return true;
  }

  if (typeof google.maps.importLibrary === "function") {
    try {
      await google.maps.importLibrary("places");
      googlePlacesLibCarregada = Boolean(google.maps.places);
      return googlePlacesLibCarregada;
    } catch (_) {
      if (typeof window !== "undefined") window.__gmapsAuthFailed = true;
      return false;
    }
  }
  return false;
}

function extrairNumeroDigitadoEndereco(texto) {
  const semCep = String(texto || "").replace(/\b\d{5}-?\d{3}\b/g, " ");
  const virgulaMatch = semCep.match(/,\s*(?:n[º°.]?\s*)?(\d{1,5}[A-Za-z]?)\b/);
  if (virgulaMatch) return virgulaMatch[1];

  const isoladoMatch = semCep.trim().match(/^(?:n[º°.]?\s*)?(\d{1,5}[A-Za-z]?)$/);
  if (isoladoMatch) return isoladoMatch[1];

  const espacoMatch = semCep.match(/[A-Za-zÀ-ÿ]{3,}\s+(?:n[º°.]?\s*)?(\d{1,5}[A-Za-z]?)(?:\s*[-,]|$)/);
  if (espacoMatch) return espacoMatch[1];
  return "";
}

function formatarSugestaoComNumero(sugestao, numeroDigitado) {
  const logradouro = (sugestao.logradouro || sugestao.titulo || "").trim();
  const complementoLocal = (sugestao.subtitulo || "")
    .replace(/\s*·\s*CEP\s*\d{5}-?\d{3}/i, "")
    .replace(/,\s*Brasil$/i, "")
    .trim();

  if (sugestao.temNumero) {
    const completoLimpo = (sugestao.completo || `${logradouro} - ${complementoLocal}`).replace(/,\s*Brasil$/i, "").trim();
    return { valor: completoLimpo, cursorPos: null, faltaNumero: false };
  }

  if (numeroDigitado) {
    const valor = complementoLocal
      ? `${logradouro}, ${numeroDigitado} - ${complementoLocal}`
      : `${logradouro}, ${numeroDigitado}`;
    return { valor, cursorPos: null, faltaNumero: false };
  }

  const prefixoComVirgula = `${logradouro}, `;
  const valor = complementoLocal
    ? `${prefixoComVirgula}- ${complementoLocal}`
    : prefixoComVirgula;
  return { valor, cursorPos: prefixoComVirgula.length, faltaNumero: true };
}

async function consultarViaCepPorCodigo(cep8, sinal) {
  const resposta = await fetch(`https://viacep.com.br/ws/${cep8}/json/`, { signal: sinal });
  if (!resposta.ok) return [];
  const dados = await resposta.json();
  if (!dados || dados.erro || !dados.logradouro) return [];

  const subtituloPartes = [
    dados.bairro,
    dados.localidade && dados.uf ? `${dados.localidade} - ${dados.uf}` : dados.localidade
  ].filter(Boolean);
  const subtituloBase = subtituloPartes.join(", ");

  return [{
    titulo: dados.logradouro,
    subtitulo: dados.cep ? `${subtituloBase} · CEP ${dados.cep}` : subtituloBase,
    logradouro: dados.logradouro,
    completo: `${dados.logradouro} - ${subtituloBase}`,
    temNumero: false
  }];
}

async function consultarGooglePlacesSugestoes(termo) {
  const disponivel = await garantirBibliotecaGooglePlaces();
  if (!disponivel || (typeof window !== "undefined" && window.__gmapsAuthFailed)) return [];

  const places = google.maps.places;

  // 1) Nova API AutocompleteSuggestion (quando habilitada na chave)
  if (places?.AutocompleteSuggestion?.fetchAutocompleteSuggestions) {
    try {
      const resultado = await Promise.race([
        places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input: termo,
          includedRegionCodes: ["br"],
          language: "pt-BR",
          locationBias: {
            center: SANTO_ANDRE_CENTRO,
            radius: 22000
          }
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000))
      ]);

      const sugestoes = (resultado?.suggestions || [])
        .map((s) => s.placePrediction)
        .filter(Boolean)
        .slice(0, 5)
        .map((pred) => {
          const textoCompleto = (pred.text?.toString?.() || "").replace(/,\s*Brasil$/i, "").trim();
          const titulo = (pred.mainText?.toString?.() || textoCompleto.split(" - ")[0] || textoCompleto).trim();
          const subtitulo = (pred.secondaryText?.toString?.() || "").replace(/,\s*Brasil$/i, "").trim();
          const temNumero = /,\s*\d{1,5}\b/.test(titulo) || /,\s*\d{1,5}\b/.test(textoCompleto);
          return {
            titulo,
            subtitulo,
            logradouro: titulo.replace(/,\s*\d+.*$/, "").trim(),
            completo: textoCompleto || (subtitulo ? `${titulo} - ${subtitulo}` : titulo),
            temNumero
          };
        })
        .filter((item) => item.titulo);

      if (sugestoes.length > 0) return sugestoes;
    } catch (_) {
      // Cai para AutocompleteService clássico ou fallback local
    }
  }

  // 2) AutocompleteService clássico do Google Places
  if (places?.AutocompleteService) {
    try {
      if (!googlePlacesServiceCache) {
        googlePlacesServiceCache = new places.AutocompleteService();
      }
      const opcoes = {
        input: termo,
        componentRestrictions: { country: "br" }
      };
      if (google.maps.LatLng) {
        opcoes.locationBias = {
          center: SANTO_ANDRE_CENTRO,
          radius: 22000
        };
      }

      const predicoes = await Promise.race([
        new Promise((resolve, reject) => {
          googlePlacesServiceCache.getPlacePredictions(opcoes, (lista, status) => {
            if (status === "OK" && Array.isArray(lista)) {
              resolve(lista);
            } else if (status === "ZERO_RESULTS") {
              resolve([]);
            } else {
              reject(new Error(String(status || "PLACES_ERROR")));
            }
          });
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000))
      ]);

      return predicoes.slice(0, 5).map((p) => {
        const descricao = (p.description || "").replace(/,\s*Brasil$/i, "").trim();
        const titulo = (p.structured_formatting?.main_text || descricao.split(",")[0] || descricao).trim();
        const subtitulo = (p.structured_formatting?.secondary_text || "").replace(/,\s*Brasil$/i, "").trim();
        const temNumero = /,\s*\d{1,5}\b/.test(titulo) || /\b\d{1,5}\b/.test(titulo.replace(/^\D+\s+\d+\s+de\s+/i, ""));
        return {
          titulo,
          subtitulo,
          logradouro: titulo.replace(/,\s*\d+.*$/, "").trim(),
          completo: descricao,
          temNumero
        };
      });
    } catch (_) {
      if (typeof window !== "undefined") window.__gmapsAuthFailed = true;
    }
  }

  return [];
}

function extrairNucleoLogradouro(termo) {
  let limpo = String(termo || "")
    .replace(/\b\d{5}-?\d{3}\b/g, " ")
    .replace(/[-,].*$/, " ")
    .replace(/\b(?:santo\s+andr[eé]|s[aã]o\s+caetano(?:\s+do\s+sul)?|s[aã]o\s+bernardo(?:\s+do\s+campo)?|campestre|sp)\b/gi, " ")
    .replace(/\b\d{1,5}[A-Za-z]?\b$/g, " ")
    .replace(/^\s*(?:rua|r\.|avenida|av\.|alameda|al\.|travessa|tv\.|pra[cç]a|estrada|rodovia)\s+/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (limpo.length < 3) {
    limpo = String(termo || "").replace(/[,0-9-]/g, " ").replace(/\s{2,}/g, " ").trim();
  }
  return limpo;
}

async function consultarViaCepRuasABC(termo, sinal) {
  const nucleo = extrairNucleoLogradouro(termo);
  if (nucleo.length < 3) return [];

  const termoNorm = normalizarTexto(termo);
  let cidadesAlvo = [...CIDADES_ABC_PRIORIDADE];
  if (termoNorm.includes("sao paulo")) {
    cidadesAlvo = [{ uf: "SP", busca: "Sao Paulo", nome: "São Paulo" }, ...cidadesAlvo];
  } else if (termoNorm.includes("maua")) {
    cidadesAlvo = [{ uf: "SP", busca: "Maua", nome: "Mauá" }, ...cidadesAlvo];
  } else if (termoNorm.includes("diadema")) {
    cidadesAlvo = [{ uf: "SP", busca: "Diadema", nome: "Diadema" }, ...cidadesAlvo];
  }

  const respostas = await Promise.allSettled(
    cidadesAlvo.map(async (cidade) => {
      const url = `https://viacep.com.br/ws/${cidade.uf}/${encodeURIComponent(cidade.busca)}/${encodeURIComponent(nucleo)}/json/`;
      const resp = await fetch(url, { signal: sinal });
      if (!resp.ok) return [];
      const lista = await resp.json();
      return Array.isArray(lista) ? lista : [];
    })
  );

  const vistos = new Set();
  const itens = [];

  respostas.forEach((res) => {
    if (res.status !== "fulfilled") return;
    res.value.forEach((item) => {
      if (!item?.logradouro) return;
      const chave = `${item.logradouro}|${item.bairro || ""}|${item.localidade || ""}`.toLowerCase();
      if (vistos.has(chave)) return;
      vistos.add(chave);

      const localTexto = [
        item.bairro,
        item.localidade && item.uf ? `${item.localidade} - ${item.uf}` : item.localidade
      ].filter(Boolean).join(", ");

      itens.push({
        titulo: item.logradouro,
        subtitulo: item.cep ? `${localTexto} · CEP ${item.cep}` : localTexto,
        logradouro: item.logradouro,
        completo: `${item.logradouro} - ${localTexto}`,
        temNumero: false
      });
    });
  });

  return itens.slice(0, 6);
}

async function buscarSugestoesEndereco(termo, sinal) {
  const texto = String(termo || "").trim();
  if (texto.length < 3) return [];

  const cepMatch = texto.match(/\b(\d{5})-?(\d{3})\b/);
  if (cepMatch) {
    const porCep = await consultarViaCepPorCodigo(`${cepMatch[1]}${cepMatch[2]}`, sinal);
    if (porCep.length > 0) return porCep;
  }

  const doGoogle = await consultarGooglePlacesSugestoes(texto);
  if (doGoogle.length > 0) return doGoogle;

  return consultarViaCepRuasABC(texto, sinal);
}

function configurarAutocompleteEndereco() {
  const input = document.getElementById("endereco-cliente");
  const lista = document.getElementById("endereco-sugestoes");
  const spinner = document.getElementById("endereco-loading");
  const dicaNumero = document.getElementById("dica-numero-endereco");

  if (!input || !lista || !input.addEventListener) return;

  let timerDebounce = null;
  let controladorAtivo = null;
  let sequencia = 0;
  let sugestoesAtuais = [];
  let indiceAtivo = -1;

  const ocultarSugestoes = () => {
    lista.hidden = true;
    lista.innerHTML = "";
    input.setAttribute?.("aria-expanded", "false");
    sugestoesAtuais = [];
    indiceAtivo = -1;
  };

  const atualizarDestaqueTeclado = () => {
    const botoes = lista.querySelectorAll?.("[data-sugestao-idx]") || [];
    botoes.forEach((btn, idx) => {
      const ativo = idx === indiceAtivo;
      btn.classList.toggle("is-highlighted", ativo);
      btn.setAttribute("aria-selected", ativo ? "true" : "false");
      if (ativo && btn.scrollIntoView) {
        btn.scrollIntoView({ block: "nearest" });
      }
    });
  };

  const aplicarSugestao = (indice) => {
    const item = sugestoesAtuais[indice];
    if (!item) return;

    const numeroDigitado = extrairNumeroDigitadoEndereco(input.value);
    const { valor, cursorPos, faltaNumero } = formatarSugestaoComNumero(item, numeroDigitado);

    input.value = valor;
    if (input.dataset) {
      input.dataset.formattedAddress = valor;
    }

    const avisoErro = document.getElementById("erro-endereco-cliente");
    if (avisoErro) avisoErro.hidden = true;
    if (dicaNumero) dicaNumero.hidden = !faltaNumero;

    ocultarSugestoes();
    input.focus?.();

    if (typeof cursorPos === "number" && input.setSelectionRange) {
      try {
        input.setSelectionRange(cursorPos, cursorPos);
      } catch (_) {}
    }
  };

  const renderizarSugestoes = (itens) => {
    sugestoesAtuais = itens;
    indiceAtivo = -1;

    if (!Array.isArray(itens) || itens.length === 0) {
      ocultarSugestoes();
      return;
    }

    lista.innerHTML = itens.map((item, idx) => `
      <li role="option" aria-selected="false">
        <button
          type="button"
          data-sugestao-idx="${idx}"
          class="address-suggestion-btn"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#B83B24" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0 mt-0.5" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
          <span class="min-w-0 flex-1">
            <span class="block text-xs sm:text-sm font-bold text-espresso-950 leading-snug">${escaparHtml(item.titulo)}</span>
            ${item.subtitulo ? `<span class="block text-[11px] text-espresso-600 leading-snug mt-0.5">${escaparHtml(item.subtitulo)}</span>` : ""}
          </span>
        </button>
      </li>
    `).join("");

    lista.hidden = false;
    input.setAttribute?.("aria-expanded", "true");
  };

  input.addEventListener("input", () => {
    if (input.dataset) delete input.dataset.formattedAddress;
    const avisoErro = document.getElementById("erro-endereco-cliente");
    if (avisoErro && input.value.trim()) avisoErro.hidden = true;

    if (dicaNumero && /\d{1,5}/.test(input.value.replace(/\b\d{5}-?\d{3}\b/g, ""))) {
      dicaNumero.hidden = true;
    }

    if (timerDebounce) clearTimeout(timerDebounce);
    if (controladorAtivo) controladorAtivo.abort();

    const termo = input.value.trim();
    if (termo.length < 3) {
      if (spinner) spinner.hidden = true;
      ocultarSugestoes();
      return;
    }

    timerDebounce = setTimeout(async () => {
      const reqAtual = ++sequencia;
      controladorAtivo = typeof AbortController !== "undefined" ? new AbortController() : null;
      if (spinner) spinner.hidden = false;

      try {
        const resultados = await buscarSugestoesEndereco(termo, controladorAtivo?.signal);
        if (reqAtual !== sequencia) return;
        renderizarSugestoes(resultados);
      } catch (err) {
        if (err?.name !== "AbortError" && reqAtual === sequencia) {
          ocultarSugestoes();
        }
      } finally {
        if (reqAtual === sequencia && spinner) {
          spinner.hidden = true;
        }
      }
    }, 240);
  });

  input.addEventListener("keydown", (event) => {
    if (lista.hidden || sugestoesAtuais.length === 0) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      indiceAtivo = (indiceAtivo + 1) % sugestoesAtuais.length;
      atualizarDestaqueTeclado();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      indiceAtivo = indiceAtivo <= 0 ? sugestoesAtuais.length - 1 : indiceAtivo - 1;
      atualizarDestaqueTeclado();
    } else if (event.key === "Enter" && indiceAtivo >= 0) {
      event.preventDefault();
      aplicarSugestao(indiceAtivo);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      ocultarSugestoes();
    }
  });

  lista.addEventListener("mousedown", (event) => {
    // Evita perder o foco do input antes do clique na sugestão ser processado
    event.preventDefault();
  });

  lista.addEventListener("click", (event) => {
    const btn = event.target.closest?.("[data-sugestao-idx]");
    if (!btn) return;
    aplicarSugestao(Number(btn.dataset.sugestaoIdx));
  });

  input.addEventListener("blur", () => {
    setTimeout(() => {
      if (document.activeElement && lista.contains?.(document.activeElement)) return;
      ocultarSugestoes();
    }, 150);
  });
}

async function inicializarAutocomplete() {
  await garantirBibliotecaGooglePlaces();
}

if (typeof window !== "undefined") {
  window.__ativarGooglePlaces = inicializarAutocomplete;
  if (!window.gm_authFailure) {
    window.gm_authFailure = () => {
      window.__gmapsAuthFailed = true;
    };
  }
  if (window.__gmapsReady) {
    inicializarAutocomplete();
  }
}
