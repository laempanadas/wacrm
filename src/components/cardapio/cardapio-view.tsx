'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import Image from 'next/image';
import { toast } from 'sonner';
import {
  Copy,
  Check,
  Share2,
  MessageCircle,
  Plus,
  Loader2,
  AlertCircle,
  Pencil,
  Trash2,
  Upload,
  RefreshCw,
  Link2,
  CheckCircle2,
  Globe,
  PauseCircle,
  PlayCircle,
  ShoppingBag,
  Store,
  Bot,
} from 'lucide-react';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  MENU,
  formatBRL,
  buildWhatsappMenuText,
  DEFAULT_EMPANADA_IMAGE,
  type DynamicMenuItem,
} from '@/lib/cardapio/menu';
import {
  DEFAULT_PRODUCT_PLACEHOLDER_IMAGE,
  generateSkuFromName,
  inferComboFlavorsFromName,
  parseAliasesInput,
} from '@/lib/cardapio/unified-catalog';
import {
  DEFAULT_MENU_STORE_SETTINGS,
  DEFAULT_STORE_PAUSE_MESSAGE,
  type MenuStoreSettings,
} from '@/lib/cardapio/store-settings';
import {
  MEDIA_MAX_BYTES_BY_KIND,
  uploadAccountMedia,
} from '@/lib/storage/upload-media';

export interface MenuItemData {
  id: string;
  sku?: string | null;
  name: string;
  price: number;
  category: string;
  is_available: boolean;
  description?: string | null;
  image_url?: string | null;
  aliases?: string[];
  combo_flavors_count?: number;
  sort_order?: number;
  meta_sync_status?: 'pending' | 'synced' | 'error' | 'skipped';
  meta_last_error?: string | null;
  created_at?: string;
  updated_at?: string;
}

const CATEGORY_OPTIONS = [
  'Empanadas Salgadas',
  'Empanadas Doces',
  'Combos',
  'Bebidas',
  'Vinhos',
];

export function CardapioView() {
  const [items, setItems] = useState<MenuItemData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Store & Omnichannel Pause Control State
  const [storeSettings, setStoreSettings] = useState<MenuStoreSettings>({
    ...DEFAULT_MENU_STORE_SETTINGS,
  });
  const [pauseReasonDraft, setPauseReasonDraft] = useState('');
  const [updatingStore, setUpdatingStore] = useState(false);
  const [bulkCategoryUpdating, setBulkCategoryUpdating] = useState<
    string | null
  >(null);

  // Meta Catalog & Commerce Settings Integration State
  const [metaCatalogId, setMetaCatalogId] = useState('');
  const [metaCatalogName, setMetaCatalogName] = useState<string | null>(null);
  const [metaStatusReason, setMetaStatusReason] = useState<string | null>(null);
  const [metaLiveCartEnabled, setMetaLiveCartEnabled] = useState<
    boolean | null
  >(null);
  const [metaLiveCatalogVisible, setMetaLiveCatalogVisible] = useState<
    boolean | null
  >(null);
  const [metaSyncing, setMetaSyncing] = useState(false);
  const [accountId, setAccountId] = useState<string | null>(null);

  // Dialog & Form State (New / Edit)
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<MenuItemData | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);

  // Delete Confirmation State
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [itemToDelete, setItemToDelete] = useState<MenuItemData | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [newName, setNewName] = useState('');
  const [newPrice, setNewPrice] = useState('');
  const [newCategory, setNewCategory] = useState(CATEGORY_OPTIONS[0]);
  const [newDescription, setNewDescription] = useState('');
  const [newImageUrl, setNewImageUrl] = useState('');
  const [imagePreview, setImagePreview] = useState('');
  const [newAvailable, setNewAvailable] = useState(true);
  const [newSku, setNewSku] = useState('');
  const [skuManuallyEdited, setSkuManuallyEdited] = useState(false);
  const [newAliasesText, setNewAliasesText] = useState('');
  const [newComboFlavorsCount, setNewComboFlavorsCount] = useState('0');

  const applyIncomingStoreSettings = useCallback(
    (incoming?: Partial<MenuStoreSettings> | null) => {
      if (!incoming || typeof incoming !== 'object') return;
      setStoreSettings((prev) => {
        const next: MenuStoreSettings = {
          is_store_open:
            typeof incoming.is_store_open === 'boolean'
              ? incoming.is_store_open
              : prev.is_store_open,
          pause_reason:
            incoming.pause_reason !== undefined
              ? incoming.pause_reason ?? null
              : prev.pause_reason,
          site_enabled:
            typeof incoming.site_enabled === 'boolean'
              ? incoming.site_enabled
              : prev.site_enabled,
          meta_catalog_visible:
            typeof incoming.meta_catalog_visible === 'boolean'
              ? incoming.meta_catalog_visible
              : prev.meta_catalog_visible,
          meta_cart_enabled:
            typeof incoming.meta_cart_enabled === 'boolean'
              ? incoming.meta_cart_enabled
              : prev.meta_cart_enabled,
          whatsapp_orders_enabled:
            typeof incoming.whatsapp_orders_enabled === 'boolean'
              ? incoming.whatsapp_orders_enabled
              : prev.whatsapp_orders_enabled,
          paused_at:
            incoming.paused_at !== undefined
              ? incoming.paused_at ?? null
              : prev.paused_at,
          schema_ready:
            typeof incoming.schema_ready === 'boolean'
              ? incoming.schema_ready
              : prev.schema_ready,
        };
        setPauseReasonDraft(next.pause_reason ?? '');
        return next;
      });
    },
    []
  );

  const fetchMenu = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const res = await fetch('/api/menu');
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(
          body.error || 'Falha ao carregar o cardápio do banco de dados.'
        );
      }
      const data = await res.json();
      setItems(Array.isArray(data.items) ? data.items : []);
      if (data.storeSettings) {
        applyIncomingStoreSettings(data.storeSettings);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Erro ao carregar o cardápio. Verifique sua conexão.'
      );
    } finally {
      setLoading(false);
    }
  }, [applyIncomingStoreSettings]);

  const fetchMetaCatalogInfo = useCallback(async () => {
    try {
      const res = await fetch('/api/menu/sync-meta');
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data.accountId === 'string') setAccountId(data.accountId);
      if (typeof data.catalogId === 'string' && data.catalogId) {
        setMetaCatalogId(data.catalogId);
      }
      if (typeof data.catalogName === 'string') {
        setMetaCatalogName(data.catalogName);
      }
      if (typeof data.reason === 'string') {
        setMetaStatusReason(data.reason);
      }
      if (data.commerceSettings) {
        if (typeof data.commerceSettings.isCartEnabled === 'boolean') {
          setMetaLiveCartEnabled(data.commerceSettings.isCartEnabled);
        }
        if (typeof data.commerceSettings.isCatalogVisible === 'boolean') {
          setMetaLiveCatalogVisible(data.commerceSettings.isCatalogVisible);
        }
      }
      if (data.storeSettings) {
        applyIncomingStoreSettings(data.storeSettings);
      }
    } catch {
      // Silencioso: a tela do cardápio continua funcionando mesmo sem WABA conectada
    }
  }, [applyIncomingStoreSettings]);

  useEffect(() => {
    void fetchMenu();
    void fetchMetaCatalogInfo();
  }, [fetchMenu, fetchMetaCatalogInfo]);

  const existingSkus = useMemo(
    () =>
      items
        .filter((i) => !editingItem || i.id !== editingItem.id)
        .map((i) => i.sku || '')
        .filter(Boolean),
    [items, editingItem]
  );

  const totalItemsCount = items.length;
  const totalAvailableCount = useMemo(
    () => items.filter((i) => i.is_available).length,
    [items]
  );

  async function handleUpdateStoreControls(
    patch: Partial<
      Pick<
        MenuStoreSettings,
        | 'is_store_open'
        | 'pause_reason'
        | 'site_enabled'
        | 'meta_catalog_visible'
        | 'meta_cart_enabled'
        | 'whatsapp_orders_enabled'
      >
    > & { also_pause_all_items?: boolean },
    successMessage: string
  ) {
    const previous = storeSettings;
    setStoreSettings((curr) => ({
      ...curr,
      ...patch,
      pause_reason:
        patch.pause_reason !== undefined
          ? patch.pause_reason ?? null
          : curr.pause_reason,
    }));
    setUpdatingStore(true);

    try {
      const res = await fetch('/api/menu/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_store_settings',
          ...patch,
          catalogId: metaCatalogId.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          data.error || 'Falha ao atualizar controle geral da loja.'
        );
      }

      if (data.storeSettings) {
        applyIncomingStoreSettings(data.storeSettings);
      }
      if (Array.isArray(data.items)) {
        setItems(data.items);
      }
      if (data.commerceSettings) {
        if (typeof data.commerceSettings.isCartEnabled === 'boolean') {
          setMetaLiveCartEnabled(data.commerceSettings.isCartEnabled);
        }
        if (typeof data.commerceSettings.isCatalogVisible === 'boolean') {
          setMetaLiveCatalogVisible(data.commerceSettings.isCatalogVisible);
        }
      }

      if (data.warning) {
        toast.warning(data.warning);
      } else {
        toast.success(successMessage);
      }
    } catch (err) {
      setStoreSettings(previous);
      toast.error(
        err instanceof Error
          ? err.message
          : 'Erro ao atualizar controle dos canais.'
      );
    } finally {
      setUpdatingStore(false);
    }
  }

  async function handleToggleGlobalStorePause() {
    const nextOpen = !storeSettings.is_store_open;
    if (!nextOpen) {
      const reason =
        pauseReasonDraft.trim() || DEFAULT_STORE_PAUSE_MESSAGE;
      await handleUpdateStoreControls(
        {
          is_store_open: false,
          pause_reason: reason,
          // Se a migration 053 ainda não tiver sido aplicada no Supabase,
          // também pausa todos os itens em menu_items como proteção imediata.
          also_pause_all_items: !storeSettings.schema_ready,
        },
        'Loja pausada em todos os canais (Site, Carrinho/Catálogo Meta e Robô/IA)!'
      );
    } else {
      await handleUpdateStoreControls(
        {
          is_store_open: true,
          site_enabled: true,
          meta_cart_enabled: true,
          meta_catalog_visible: true,
          whatsapp_orders_enabled: true,
        },
        'Loja reaberta! Site, Catálogo/Carrinho Meta e Robô/IA voltaram a receber pedidos.'
      );
    }
  }

  async function handleBulkItemsAvailability(
    isAvailable: boolean,
    category?: string
  ) {
    const lockKey = category ?? '__ALL__';
    setBulkCategoryUpdating(lockKey);
    const previousItems = items;

    setItems((prev) =>
      prev.map((item) =>
        !category || item.category === category
          ? { ...item, is_available: isAvailable }
          : item
      )
    );

    try {
      const res = await fetch('/api/menu/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_items_availability',
          is_available: isAvailable,
          ...(category ? { category } : {}),
          catalogId: metaCatalogId.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          data.error || 'Falha ao atualizar disponibilidade em lote.'
        );
      }

      if (Array.isArray(data.items)) {
        setItems(data.items);
      }

      if (category) {
        toast.success(
          isAvailable
            ? `Categoria "${category}" ativada no WhatsApp, Site e Meta!`
            : `Categoria "${category}" pausada no WhatsApp, Site e Meta!`
        );
      } else {
        toast.success(
          isAvailable
            ? `Todos os ${data.updatedCount ?? items.length} itens foram ativados nos 3 canais!`
            : `Todos os ${data.updatedCount ?? items.length} itens foram pausados nos 3 canais!`
        );
      }
    } catch (err) {
      setItems(previousItems);
      toast.error(
        err instanceof Error
          ? err.message
          : 'Erro ao atualizar itens em lote.'
      );
    } finally {
      setBulkCategoryUpdating(null);
    }
  }

  function handleOpenCreate() {
    setEditingItem(null);
    setNewName('');
    setNewPrice('');
    setNewCategory(CATEGORY_OPTIONS[0]);
    setNewDescription('');
    setNewImageUrl('');
    setImagePreview('');
    setNewAvailable(true);
    setNewSku('');
    setSkuManuallyEdited(false);
    setNewAliasesText('');
    setNewComboFlavorsCount('0');
    setDialogOpen(true);
  }

  function handleOpenEdit(item: MenuItemData) {
    setEditingItem(item);
    setNewName(item.name || '');
    setNewPrice(String(item.price ?? '').replace('.', ','));
    setNewCategory(item.category || CATEGORY_OPTIONS[0]);
    setNewDescription(item.description || '');
    setNewImageUrl(item.image_url || '');
    setImagePreview(item.image_url || DEFAULT_PRODUCT_PLACEHOLDER_IMAGE);
    setNewAvailable(item.is_available ?? true);
    setNewSku(item.sku || generateSkuFromName(item.name, item.category));
    setSkuManuallyEdited(true);
    setNewAliasesText((item.aliases ?? []).join(', '));
    setNewComboFlavorsCount(String(item.combo_flavors_count ?? 0));
    setDialogOpen(true);
  }

  function handleNameChange(value: string) {
    setNewName(value);
    if (!editingItem && !skuManuallyEdited) {
      setNewSku(
        value.trim()
          ? generateSkuFromName(value, newCategory, existingSkus)
          : ''
      );
      if (newCategory === 'Combos') {
        const inferred = inferComboFlavorsFromName(value);
        if (inferred > 0) setNewComboFlavorsCount(String(inferred));
      }
    }
  }

  function handleCategoryChange(category: string) {
    setNewCategory(category);
    if (!editingItem && !skuManuallyEdited && newName.trim()) {
      setNewSku(generateSkuFromName(newName, category, existingSkus));
    }
    if (category === 'Combos' && Number(newComboFlavorsCount) === 0) {
      const inferred = inferComboFlavorsFromName(newName);
      setNewComboFlavorsCount(String(inferred > 0 ? inferred : 4));
    } else if (category !== 'Combos' && !editingItem) {
      setNewComboFlavorsCount('0');
    }
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > MEDIA_MAX_BYTES_BY_KIND.image) {
      toast.error('A imagem deve ter no máximo 5 MB.');
      return;
    }

    setUploadingImage(true);
    try {
      let uploaded;
      try {
        uploaded = await uploadAccountMedia('menu-media', file);
      } catch {
        uploaded = await uploadAccountMedia('flow-media', file);
      }
      setNewImageUrl(uploaded.publicUrl);
      setImagePreview(uploaded.publicUrl);
      toast.success('Foto enviada com sucesso!');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar a foto para o Storage.';
      toast.error(msg);
    } finally {
      setUploadingImage(false);
    }
  }

  const groupedCategories = useMemo(() => {
    const map = new Map<string, MenuItemData[]>();

    for (const catName of CATEGORY_OPTIONS) {
      map.set(catName, []);
    }
    for (const cat of MENU) {
      if (!map.has(cat.title)) {
        map.set(cat.title, []);
      }
    }

    for (const item of items) {
      const cat = item.category || 'Outros';
      const list = map.get(cat) ?? [];
      list.push(item);
      map.set(cat, list);
    }

    const result: Array<{
      category: string;
      items: MenuItemData[];
      emoji: string;
      subtitle?: string;
    }> = [];

    for (const [catName, catItems] of map.entries()) {
      if (catItems.length === 0) continue;
      const staticCat = MENU.find(
        (c) => c.title.toLowerCase() === catName.toLowerCase()
      );
      result.push({
        category: catName,
        items: catItems,
        emoji: staticCat?.emoji || '🫔',
        subtitle: staticCat?.subtitle,
      });
    }

    return result;
  }, [items]);

  async function handleToggleAvailability(item: MenuItemData) {
    const updatedStatus = !item.is_available;

    setItems((prev) =>
      prev.map((i) =>
        i.id === item.id ? { ...i, is_available: updatedStatus } : i
      )
    );

    try {
      const res = await fetch(`/api/menu/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_available: updatedStatus }),
      });

      if (!res.ok) {
        throw new Error('Falha ao atualizar disponibilidade.');
      }

      const body = await res.json().catch(() => ({}));
      if (body.item) {
        setItems((prev) =>
          prev.map((i) => (i.id === item.id ? { ...i, ...body.item } : i))
        );
      }

      toast.success(
        updatedStatus
          ? `${item.name} ativado no WhatsApp, Site e Meta!`
          : `${item.name} pausado (esgotado) no WhatsApp, Site e Meta!`
      );
    } catch (err) {
      setItems((prev) =>
        prev.map((i) =>
          i.id === item.id ? { ...i, is_available: item.is_available } : i
        )
      );
      toast.error(
        err instanceof Error
          ? err.message
          : 'Erro ao atualizar disponibilidade.'
      );
    }
  }

  async function handleSaveItem(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim() || !newCategory.trim() || !newPrice.trim()) {
      toast.error('Preencha nome, categoria e preço.');
      return;
    }

    const comboCount = Math.max(
      0,
      Math.min(30, Math.trunc(Number(newComboFlavorsCount) || 0))
    );
    const resolvedSku =
      newSku.trim() ||
      generateSkuFromName(newName.trim(), newCategory.trim(), existingSkus);

    setSubmitting(true);
    try {
      const payload = {
        name: newName.trim(),
        price: newPrice.trim(),
        category: newCategory.trim(),
        description: newDescription.trim() || null,
        image_url:
          newImageUrl.trim() || DEFAULT_PRODUCT_PLACEHOLDER_IMAGE,
        is_available: newAvailable,
        sku: resolvedSku,
        aliases: parseAliasesInput(newAliasesText),
        combo_flavors_count: comboCount,
      };

      if (editingItem) {
        const res = await fetch(`/api/menu/${editingItem.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(body.error || 'Falha ao atualizar item.');
        }

        const updatedItem = body.item;
        setItems((prev) =>
          prev.map((i) =>
            i.id === editingItem.id ? { ...i, ...updatedItem } : i
          )
        );
        toast.success(
          `Item "${updatedItem.name}" atualizado em todos os canais!`
        );
      } else {
        const res = await fetch('/api/menu', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(body.error || 'Falha ao cadastrar item.');
        }

        const createdItem = body.item;
        setItems((prev) => [...prev, createdItem]);
        toast.success(
          `Item "${createdItem.name}" cadastrado e publicado nos canais!`
        );
      }

      setDialogOpen(false);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Falha ao salvar item.';
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteItem() {
    if (!itemToDelete) return;
    setDeleting(true);
    const id = itemToDelete.id;
    const name = itemToDelete.name;
    const previousItems = items;

    setItems((prev) => prev.filter((i) => i.id !== id));

    try {
      const res = await fetch(`/api/menu/${id}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        throw new Error('Falha ao remover item.');
      }
      toast.success(
        `Item "${name}" removido do cardápio, do Site e do Catálogo Meta!`
      );
    } catch (err) {
      setItems(previousItems);
      toast.error(
        err instanceof Error ? err.message : 'Erro ao excluir item.'
      );
    } finally {
      setDeleting(false);
      setDeleteConfirmOpen(false);
      setItemToDelete(null);
      setDialogOpen(false);
    }
  }

  async function handleSyncAllMeta() {
    setMetaSyncing(true);
    try {
      const res = await fetch('/api/menu/sync-meta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          catalogId: metaCatalogId.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (data.commerceSettings) {
        if (typeof data.commerceSettings.isCartEnabled === 'boolean') {
          setMetaLiveCartEnabled(data.commerceSettings.isCartEnabled);
        }
        if (typeof data.commerceSettings.isCatalogVisible === 'boolean') {
          setMetaLiveCatalogVisible(data.commerceSettings.isCatalogVisible);
        }
      }

      if (data.synced) {
        if (data.catalogId) setMetaCatalogId(data.catalogId);
        setMetaStatusReason('ok');
        toast.success(
          `Catálogo e Carrinho Meta sincronizados (${data.itemCount} produtos enviados)!`
        );
        void fetchMenu();
      } else {
        toast.warning(
          data.error ||
            'Sincronização via API pendente. Informe o ID do Catálogo Meta ou use a URL de Feed CSV automático no Meta Commerce Manager.'
        );
      }
    } catch {
      toast.error('Erro de conexão ao sincronizar com a Meta.');
    } finally {
      setMetaSyncing(false);
    }
  }

  async function copyToClipboard(text: string, successMsg: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success(successMsg);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Não foi possível copiar. Copie manualmente.');
    }
  }

  function handleCopyMetaFeedUrl() {
    const origin =
      typeof window !== 'undefined'
        ? window.location.origin
        : 'https://wacrm-eta-ten.vercel.app';
    const query = accountId ? `?account_id=${accountId}` : '';
    const feedUrl = `${origin}/api/public/meta-catalog.csv${query}`;
    void copyToClipboard(
      feedUrl,
      'URL do Feed CSV da Meta copiada! Cole em Fonte de Dados (Lista Agendada) no Meta Commerce Manager.'
    );
  }

  function handleCopyPublicApiUrl() {
    const origin =
      typeof window !== 'undefined'
        ? window.location.origin
        : 'https://wacrm-eta-ten.vercel.app';
    const query = accountId ? `?account_id=${accountId}` : '';
    const apiUrl = `${origin}/api/public/cardapio${query}`;
    void copyToClipboard(apiUrl, 'URL pública do cardápio (JSON) copiada!');
  }

  function handleCopyMenu() {
    const text = buildWhatsappMenuText(items as DynamicMenuItem[]);
    void copyToClipboard(
      text,
      'Cardápio copiado! Cole no WhatsApp para enviar.'
    );
  }

  async function handleShare() {
    const text = buildWhatsappMenuText(items as DynamicMenuItem[]);
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({ title: 'La Empanadas — Cardápio', text });
        return;
      } catch {
        // Fallback to clipboard
      }
    }
    void copyToClipboard(text, 'Cardápio copiado! Compartilhe onde quiser.');
  }

  function handleWhatsappShare() {
    const text = encodeURIComponent(
      buildWhatsappMenuText(items as DynamicMenuItem[])
    );
    window.open(`https://wa.me/?text=${text}`, '_blank', 'noopener');
  }

  const isStoreOpen = storeSettings.is_store_open;
  const effectiveSiteOpen = isStoreOpen && storeSettings.site_enabled;
  const effectiveMetaCartOpen = isStoreOpen && storeSettings.meta_cart_enabled;
  const effectiveWhatsAppOpen =
    isStoreOpen && storeSettings.whatsapp_orders_enabled;

  return (
    <div className="space-y-6">
      {/* Cabeçalho */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-foreground text-2xl font-bold">
            Cardápio & Controle Omnichannel
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Controle total no CRM: pause a loja toda, canais específicos,
            categorias inteiras ou sabores individuais (WhatsApp/IA + Site +
            Meta).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={handleOpenCreate} className="gap-2 shadow-sm">
            <Plus className="h-4 w-4" />
            Novo Item
          </Button>
          <Button variant="outline" onClick={handleCopyMenu}>
            {copied ? (
              <Check className="h-4 w-4" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
            Copiar WhatsApp
          </Button>
          <Button variant="outline" onClick={handleShare}>
            <Share2 className="h-4 w-4" />
            Compartilhar
          </Button>
          <Button variant="secondary" onClick={handleWhatsappShare}>
            <MessageCircle className="h-4 w-4" />
            WhatsApp
          </Button>
        </div>
      </div>

      {/* Central de Controle Geral: Loja Aberta / Pausar Tudo + Canais + Meta */}
      <Card
        className={
          isStoreOpen
            ? 'border-emerald-500/30 bg-emerald-500/5'
            : 'border-destructive/40 bg-destructive/5'
        }
      >
        <CardContent className="p-4 space-y-4">
          {/* Linha 1: Status Geral da Loja + Botão 1-Clique Pausar Tudo / Reabrir */}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={isStoreOpen ? 'secondary' : 'destructive'}
                  className="gap-1.5 px-2.5 py-0.5 text-xs font-semibold"
                >
                  <span
                    className={`inline-block h-2 w-2 rounded-full ${
                      isStoreOpen
                        ? 'bg-emerald-500 animate-pulse'
                        : 'bg-white'
                    }`}
                  />
                  {isStoreOpen
                    ? 'Loja Aberta (Recebendo Pedidos)'
                    : 'Loja Pausada (Todos os Canais Bloqueados)'}
                </Badge>
                <Badge variant="outline" className="text-xs">
                  {totalAvailableCount}/{totalItemsCount} produtos ativos no
                  estoque
                </Badge>
              </div>
              <p className="text-muted-foreground text-xs">
                {isStoreOpen
                  ? 'Ao clicar em "Pausar Tudo", o CRM bloqueia novos pedidos no Site, desativa o Carrinho da Meta (marcando o catálogo como sem estoque) e avisa automaticamente no Robô/IA, preservando os sabores que já estavam esgotados.'
                  : `Motivo ativo exibido aos clientes: "${storeSettings.pause_reason || DEFAULT_STORE_PAUSE_MESSAGE}"`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Button
                type="button"
                variant={isStoreOpen ? 'destructive' : 'default'}
                onClick={() => void handleToggleGlobalStorePause()}
                disabled={updatingStore || loading}
                className={
                  isStoreOpen
                    ? 'gap-2 font-semibold shadow-sm'
                    : 'gap-2 font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                }
              >
                {updatingStore ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : isStoreOpen ? (
                  <PauseCircle className="h-4 w-4" />
                ) : (
                  <PlayCircle className="h-4 w-4" />
                )}
                {isStoreOpen
                  ? 'Pausar Tudo (Loja)'
                  : 'Reabrir Loja (Todos os Canais)'}
              </Button>
            </div>
          </div>

          {/* Linha 2: Mensagem de Pausa Customizável */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Label
              htmlFor="store-pause-reason"
              className="text-xs font-medium shrink-0 text-muted-foreground"
            >
              Aviso quando pausado:
            </Label>
            <Input
              id="store-pause-reason"
              placeholder="Ex: Forno lotado! Voltamos em 30 minutos. / Encerramos por hoje, até amanhã às 18h!"
              value={pauseReasonDraft}
              onChange={(e) => setPauseReasonDraft(e.target.value)}
              className="h-8 text-xs bg-background flex-1"
            />
            {pauseReasonDraft.trim() !==
              (storeSettings.pause_reason ?? '').trim() && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs shrink-0"
                disabled={updatingStore}
                onClick={() =>
                  void handleUpdateStoreControls(
                    { pause_reason: pauseReasonDraft.trim() || null },
                    'Mensagem de pausa atualizada!'
                  )
                }
              >
                Salvar aviso
              </Button>
            )}
          </div>

          {/* Linha 3: Controles Individuais por Canal (Site, Carrinho Meta, Vitrine Meta, Robô/IA) */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4 pt-1">
            {/* Canal 1: Site */}
            <div className="flex items-center justify-between rounded-lg border border-border/70 bg-background/80 px-3 py-2">
              <div className="min-w-0 pr-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Globe className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                  <span className="truncate">Site laempanadas.com.br</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {effectiveSiteOpen
                    ? 'Aberto para pedidos'
                    : 'Bloqueado (Loja pausada)'}
                </p>
              </div>
              <Switch
                checked={effectiveSiteOpen}
                disabled={updatingStore || !isStoreOpen}
                onCheckedChange={(checked) =>
                  void handleUpdateStoreControls(
                    { site_enabled: checked },
                    checked
                      ? 'Pedidos pelo Site ativados!'
                      : 'Pedidos pelo Site pausados!'
                  )
                }
                aria-label="Alternar pedidos no Site"
              />
            </div>

            {/* Canal 2: Carrinho Nativo Meta */}
            <div className="flex items-center justify-between rounded-lg border border-border/70 bg-background/80 px-3 py-2">
              <div className="min-w-0 pr-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <ShoppingBag className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                  <span className="truncate">Carrinho Meta (WhatsApp)</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {effectiveMetaCartOpen
                    ? 'Clientes podem enviar sacola'
                    : 'Sacola bloqueada + sem estoque'}
                  {metaLiveCartEnabled !== null
                    ? ` (Meta: ${metaLiveCartEnabled ? 'ON' : 'OFF'})`
                    : ''}
                </p>
              </div>
              <Switch
                checked={effectiveMetaCartOpen}
                disabled={updatingStore || !isStoreOpen}
                onCheckedChange={(checked) =>
                  void handleUpdateStoreControls(
                    { meta_cart_enabled: checked },
                    checked
                      ? 'Carrinho da Meta ativado no WhatsApp!'
                      : 'Carrinho da Meta pausado no WhatsApp!'
                  )
                }
                aria-label="Alternar Carrinho da Meta no WhatsApp"
              />
            </div>

            {/* Canal 3: Vitrine do Catálogo no Perfil WhatsApp */}
            <div className="flex items-center justify-between rounded-lg border border-border/70 bg-background/80 px-3 py-2">
              <div className="min-w-0 pr-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Store className="h-3.5 w-3.5 text-primary shrink-0" />
                  <span className="truncate">Vitrine Catálogo Meta</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {storeSettings.meta_catalog_visible
                    ? 'Visível no perfil WhatsApp'
                    : 'Oculta no perfil WhatsApp'}
                  {metaLiveCatalogVisible !== null
                    ? ` (Meta: ${metaLiveCatalogVisible ? 'ON' : 'OFF'})`
                    : ''}
                </p>
              </div>
              <Switch
                checked={storeSettings.meta_catalog_visible}
                disabled={updatingStore}
                onCheckedChange={(checked) =>
                  void handleUpdateStoreControls(
                    { meta_catalog_visible: checked },
                    checked
                      ? 'Vitrine do catálogo exibida no WhatsApp!'
                      : 'Vitrine do catálogo ocultada no WhatsApp!'
                  )
                }
                aria-label="Alternar visibilidade da vitrine do catálogo Meta"
              />
            </div>

            {/* Canal 4: Robô & IA no WhatsApp */}
            <div className="flex items-center justify-between rounded-lg border border-border/70 bg-background/80 px-3 py-2">
              <div className="min-w-0 pr-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Bot className="h-3.5 w-3.5 text-purple-600 shrink-0" />
                  <span className="truncate">Robô & IA (Texto Livre)</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {effectiveWhatsAppOpen
                    ? 'Aceitando novos pedidos'
                    : 'Responde aviso de pausa'}
                </p>
              </div>
              <Switch
                checked={effectiveWhatsAppOpen}
                disabled={updatingStore || !isStoreOpen}
                onCheckedChange={(checked) =>
                  void handleUpdateStoreControls(
                    { whatsapp_orders_enabled: checked },
                    checked
                      ? 'Novos pedidos no Robô/IA ativados!'
                      : 'Novos pedidos no Robô/IA pausados!'
                  )
                }
                aria-label="Alternar novos pedidos no Robô e IA do WhatsApp"
              />
            </div>
          </div>

          {/* Linha 4: Estoque em Lote + Sincronização Catálogo Meta & Links Públicos */}
          <div className="flex flex-col gap-3 border-t border-border/60 pt-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                disabled={
                  bulkCategoryUpdating !== null ||
                  items.length === 0 ||
                  totalAvailableCount === 0
                }
                onClick={() => void handleBulkItemsAvailability(false)}
              >
                {bulkCategoryUpdating === '__ALL__' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PauseCircle className="h-3.5 w-3.5 text-destructive" />
                )}
                Pausar Todos os Itens
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                disabled={
                  bulkCategoryUpdating !== null ||
                  items.length === 0 ||
                  totalAvailableCount === totalItemsCount
                }
                onClick={() => void handleBulkItemsAvailability(true)}
              >
                {bulkCategoryUpdating === '__ALL__' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                )}
                Ativar Todos os Itens
              </Button>
              <Badge
                variant={metaCatalogId ? 'secondary' : 'outline'}
                className="gap-1 text-[11px]"
              >
                <RefreshCw className="h-3 w-3 text-primary" />
                {metaCatalogId
                  ? `Catálogo Meta: ${metaCatalogName || metaCatalogId}`
                  : metaStatusReason === 'no_whatsapp_config'
                    ? 'Meta: Conecte WABA ou use Feed CSV'
                    : 'Meta: Informe ID do Catálogo ou use Feed CSV'}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Input
                placeholder="ID Catálogo Meta (opcional)"
                value={metaCatalogId}
                onChange={(e) => setMetaCatalogId(e.target.value)}
                className="h-8 w-48 text-xs bg-background"
                aria-label="ID do Catálogo da Meta"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={() => void handleSyncAllMeta()}
                disabled={metaSyncing || items.length === 0}
              >
                {metaSyncing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Sincronizar Meta
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={handleCopyMetaFeedUrl}
                title="Copiar link CSV para Lista de Dados Agendada no Meta Commerce Manager"
              >
                <Link2 className="h-3.5 w-3.5" />
                Feed CSV Meta
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={handleCopyPublicApiUrl}
                title="Copiar URL do JSON público consumido pelo site"
              >
                <Globe className="h-3.5 w-3.5" />
                JSON Site
              </Button>
            </div>
          </div>

          {!storeSettings.schema_ready && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                Para persistir o modo Loja Aberta/Pausada separadamente do
                estoque individual e os SKUs no banco, execute{' '}
                <code className="font-mono">
                  docs/deploy-052-053-cardapio.sql
                </code>{' '}
                no SQL Editor do Supabase.
              </span>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Loading state */}
      {loading ? (
        <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
          <Loader2 className="h-8 w-8 animate-spin mb-3 text-primary" />
          <p className="text-sm">Carregando itens do cardápio...</p>
        </div>
      ) : error ? (
        <div className="rounded-lg border border-destructive/25 bg-destructive/10 p-4 text-destructive flex items-center gap-3">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <p className="text-sm">{error}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void fetchMenu()}
            className="ml-auto"
          >
            Tentar novamente
          </Button>
        </div>
      ) : groupedCategories.length === 0 ? (
        <Card className="p-8 text-center">
          <div className="max-w-sm mx-auto space-y-3">
            <p className="text-3xl">🫔</p>
            <h3 className="text-lg font-semibold text-foreground">
              Nenhum item cadastrado
            </h3>
            <p className="text-sm text-muted-foreground">
              Cadastre o primeiro item do seu cardápio clicando no botão abaixo.
            </p>
            <Button onClick={handleOpenCreate} className="mt-2">
              <Plus className="h-4 w-4 mr-2" />
              Adicionar Primeiro Item
            </Button>
          </div>
        </Card>
      ) : (
        /* Categorias e Itens */
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {groupedCategories.map((group) => {
            const total = group.items.length;
            const availableCount = group.items.filter(
              (i) => i.is_available
            ).length;
            const anyAvailable = availableCount > 0;
            const isCategoryBusy = bulkCategoryUpdating === group.category;

            return (
              <Card key={group.category} className="flex flex-col">
                <CardHeader className="pb-3 border-b border-border/55">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="flex items-center gap-2 text-lg">
                      <span aria-hidden>{group.emoji}</span>
                      {group.category}
                    </CardTitle>
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className="text-xs">
                        {availableCount}/{total} disponíveis
                      </Badge>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs gap-1"
                        disabled={bulkCategoryUpdating !== null}
                        onClick={() =>
                          void handleBulkItemsAvailability(
                            !anyAvailable,
                            group.category
                          )
                        }
                        title={
                          anyAvailable
                            ? `Pausar todos os itens de ${group.category}`
                            : `Ativar todos os itens de ${group.category}`
                        }
                      >
                        {isCategoryBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : anyAvailable ? (
                          <PauseCircle className="h-3.5 w-3.5 text-muted-foreground" />
                        ) : (
                          <PlayCircle className="h-3.5 w-3.5 text-emerald-600" />
                        )}
                        {anyAvailable ? 'Pausar categoria' : 'Ativar categoria'}
                      </Button>
                    </div>
                  </div>
                  {group.subtitle ? (
                    <CardDescription>{group.subtitle}</CardDescription>
                  ) : null}
                </CardHeader>

                <CardContent className="flex-1 p-0">
                  <ul className="divide-border divide-y">
                    {group.items.map((item) => {
                      const itemImage =
                        item.image_url ||
                        DEFAULT_PRODUCT_PLACEHOLDER_IMAGE ||
                        DEFAULT_EMPANADA_IMAGE;
                      return (
                        <li
                          key={item.id}
                          className={`flex items-center justify-between gap-3 p-3.5 transition-colors group ${
                            item.is_available && isStoreOpen
                              ? 'hover:bg-muted/40'
                              : 'bg-muted/20 opacity-75'
                          }`}
                        >
                          {/* Detalhes do Item com Imagem */}
                          <div className="flex min-w-0 items-center gap-3">
                            <div className="relative w-12 h-12 rounded-lg border border-border overflow-hidden bg-muted flex items-center justify-center shrink-0 shadow-xs">
                              <Image
                                unoptimized
                                width={48}
                                height={48}
                                src={itemImage}
                                alt={item.name}
                                className="w-full h-full object-cover"
                                onError={(e) => {
                                  (e.target as HTMLImageElement).src =
                                    DEFAULT_EMPANADA_IMAGE;
                                }}
                              />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <p
                                  className={`text-sm font-medium leading-snug truncate ${
                                    item.is_available
                                      ? 'text-foreground'
                                      : 'text-muted-foreground line-through'
                                  }`}
                                >
                                  {item.name}
                                </p>
                              </div>
                              {item.description ? (
                                <p className="text-muted-foreground text-xs line-clamp-1 mt-0.5">
                                  {item.description}
                                </p>
                              ) : null}
                              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                <span className="text-primary font-semibold text-xs">
                                  {formatBRL(item.price)}
                                </span>
                                <Badge
                                  variant={
                                    !item.is_available
                                      ? 'destructive'
                                      : isStoreOpen
                                        ? 'secondary'
                                        : 'outline'
                                  }
                                  className="text-[10px] px-1.5 py-0 h-4"
                                >
                                  {!item.is_available
                                    ? 'Pausado'
                                    : isStoreOpen
                                      ? 'Disponível'
                                      : 'Loja pausada'}
                                </Badge>
                                {(item.combo_flavors_count ?? 0) > 0 ? (
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] px-1.5 py-0 h-4"
                                  >
                                    {item.combo_flavors_count} sabores
                                  </Badge>
                                ) : null}
                                {item.sku ? (
                                  <span
                                    className="text-[10px] font-mono text-muted-foreground/80 truncate max-w-[140px]"
                                    title={`SKU Site/Meta: ${item.sku}`}
                                  >
                                    #{item.sku}
                                  </span>
                                ) : null}
                                {item.meta_sync_status === 'synced' ? (
                                  <span
                                    className="text-[10px] text-emerald-600 font-medium"
                                    title="Sincronizado com o Catálogo da Meta"
                                  >
                                    • Meta OK
                                  </span>
                                ) : item.meta_sync_status === 'error' ? (
                                  <span
                                    className="text-[10px] text-amber-600 font-medium"
                                    title={
                                      item.meta_last_error ||
                                      'Falha ao sincronizar com Meta'
                                    }
                                  >
                                    • Meta pendente
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </div>

                          {/* Ações: Editar, Excluir e Switch */}
                          <div className="flex items-center gap-1.5 shrink-0 pl-2">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-foreground opacity-60 group-hover:opacity-100 transition-opacity"
                              onClick={() => handleOpenEdit(item)}
                              title="Editar Item"
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 opacity-60 group-hover:opacity-100 transition-opacity"
                              onClick={() => {
                                setItemToDelete(item);
                                setDeleteConfirmOpen(true);
                              }}
                              title="Excluir Item"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                            <div className="flex items-center gap-1.5 ml-1">
                              <span className="text-xs text-muted-foreground hidden sm:inline">
                                {item.is_available ? 'Ativo' : 'Pausado'}
                              </span>
                              <Switch
                                checked={item.is_available}
                                onCheckedChange={() =>
                                  void handleToggleAvailability(item)
                                }
                                aria-label={`Alternar disponibilidade de ${item.name}`}
                              />
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Modal / Dialog Novo / Editar Item */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="border-border bg-popover text-popover-foreground sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <form onSubmit={handleSaveItem}>
            <DialogHeader>
              <DialogTitle>
                {editingItem
                  ? 'Editar Item do Cardápio'
                  : 'Novo Item do Cardápio'}
              </DialogTitle>
              <DialogDescription>
                {editingItem
                  ? 'A atualização reflete automaticamente no WhatsApp, no Site e no Catálogo da Meta.'
                  : 'Cadastre o novo produto uma única vez — o CRM publica no WhatsApp, no Site e na Meta.'}
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4 py-4">
              {/* Nome / Sabor */}
              <div className="space-y-1.5">
                <Label htmlFor="item-name">Nome / Sabor *</Label>
                <Input
                  id="item-name"
                  placeholder="Ex: Empanada de Costela Desfiada"
                  value={newName}
                  onChange={(e) => handleNameChange(e.target.value)}
                  required
                />
              </div>

              {/* Categoria e Preço lado a lado */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="item-category">Categoria *</Label>
                  <select
                    id="item-category"
                    value={newCategory}
                    onChange={(e) => handleCategoryChange(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    required
                  >
                    {CATEGORY_OPTIONS.map((cat) => (
                      <option
                        key={cat}
                        value={cat}
                        className="bg-background text-foreground"
                      >
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="item-price">Preço (R$) *</Label>
                  <Input
                    id="item-price"
                    placeholder="14,00"
                    value={newPrice}
                    onChange={(e) => setNewPrice(e.target.value)}
                    required
                  />
                </div>
              </div>

              {/* Descrição */}
              <div className="space-y-1.5">
                <Label htmlFor="item-description">Descrição</Label>
                <Input
                  id="item-description"
                  placeholder="Ex: Costela bovina assada lentamente com queijo muçarela"
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                />
              </div>

              {/* Apelidos / Sinônimos para o Robô do WhatsApp */}
              <div className="space-y-1.5">
                <Label htmlFor="item-aliases">
                  Apelidos no WhatsApp (separados por vírgula)
                </Label>
                <Input
                  id="item-aliases"
                  placeholder="Ex: costela, costela desfiada, costela com queijo"
                  value={newAliasesText}
                  onChange={(e) => setNewAliasesText(e.target.value)}
                />
                <p className="text-muted-foreground text-[11px]">
                  Palavras curtas que os clientes digitam no WhatsApp para o
                  robô reconhecer este sabor automaticamente.
                </p>
              </div>

              {/* Sabores de Combo + SKU */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="item-combo-count">
                    Sabores a escolher (Combo)
                  </Label>
                  <Input
                    id="item-combo-count"
                    type="number"
                    min={0}
                    max={30}
                    value={newComboFlavorsCount}
                    onChange={(e) => setNewComboFlavorsCount(e.target.value)}
                  />
                  <p className="text-muted-foreground text-[11px]">
                    0 para item avulso; 4 ou 8 para abrir seletor de sabores no
                    Site e no WhatsApp.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="item-sku">Código SKU (Site / Meta)</Label>
                  <Input
                    id="item-sku"
                    placeholder="emp_costela"
                    value={newSku}
                    onChange={(e) => {
                      setNewSku(e.target.value);
                      setSkuManuallyEdited(true);
                    }}
                    className="font-mono text-xs"
                  />
                  <p className="text-muted-foreground text-[11px]">
                    Gerado automaticamente. Conecta o produto ao Site e à Meta.
                  </p>
                </div>
              </div>

              {/* Imagem do Produto (Upload Supabase Storage ou URL) */}
              <div className="space-y-2">
                <Label>Foto do Produto</Label>
                <div className="flex items-center gap-4">
                  <div className="relative w-16 h-16 rounded-lg border border-border overflow-hidden bg-muted flex items-center justify-center shrink-0 shadow-xs">
                    <Image
                      unoptimized
                      width={64}
                      height={64}
                      src={
                        imagePreview ||
                        DEFAULT_PRODUCT_PLACEHOLDER_IMAGE ||
                        DEFAULT_EMPANADA_IMAGE
                      }
                      alt="Preview"
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src =
                          DEFAULT_EMPANADA_IMAGE;
                      }}
                    />
                  </div>
                  <div className="flex-1 space-y-2">
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="relative gap-1.5 text-xs h-8"
                        disabled={uploadingImage}
                        onClick={() =>
                          document.getElementById('image-file-input')?.click()
                        }
                      >
                        {uploadingImage ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Upload className="h-3.5 w-3.5" />
                        )}
                        {uploadingImage ? 'Enviando foto...' : 'Enviar foto'}
                      </Button>
                      <input
                        id="image-file-input"
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/avif"
                        className="hidden"
                        onChange={(e) => void handleFileChange(e)}
                      />
                      {newImageUrl && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-xs h-8 text-destructive hover:text-destructive"
                          onClick={() => {
                            setNewImageUrl('');
                            setImagePreview('');
                          }}
                        >
                          Remover
                        </Button>
                      )}
                    </div>
                    <Input
                      placeholder="Ou cole a URL https:// da foto..."
                      value={newImageUrl}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNewImageUrl(val);
                        setImagePreview(val);
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Disponível para venda imediata */}
              <div className="flex items-center justify-between pt-2 border-t border-border/50">
                <Label htmlFor="item-available" className="cursor-pointer">
                  Disponível para venda imediata
                </Label>
                <Switch
                  id="item-available"
                  checked={newAvailable}
                  onCheckedChange={setNewAvailable}
                />
              </div>
            </div>

            <DialogFooter className="flex items-center justify-between pt-2">
              {editingItem ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => {
                    setItemToDelete(editingItem);
                    setDeleteConfirmOpen(true);
                  }}
                >
                  <Trash2 className="h-4 w-4" />
                  Excluir Item
                </Button>
              ) : (
                <div />
              )}
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setDialogOpen(false)}
                  disabled={submitting || uploadingImage}
                >
                  Cancelar
                </Button>
                <Button type="submit" disabled={submitting || uploadingImage}>
                  {submitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin mr-2" />
                      Salvando...
                    </>
                  ) : editingItem ? (
                    'Salvar Alterações'
                  ) : (
                    'Cadastrar Item'
                  )}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal de Confirmação de Exclusão (Safety Dialog) */}
      <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <DialogContent className="border-border bg-popover text-popover-foreground sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Excluir Item do Cardápio</DialogTitle>
            <DialogDescription className="space-y-1">
              <span>Tem certeza que deseja excluir </span>
              <strong className="text-foreground">{itemToDelete?.name}</strong>
              <span>
                ? Ele será removido imediatamente do Robô/IA, do Site e do
                Catálogo da Meta (preservando o histórico contábil de pedidos
                antigos).
              </span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDeleteConfirmOpen(false);
                setItemToDelete(null);
              }}
              disabled={deleting}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void handleDeleteItem()}
              disabled={deleting}
            >
              {deleting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  Excluindo...
                </>
              ) : (
                'Sim, Excluir'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
