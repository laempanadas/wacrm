'use client';

import { useState, useEffect, useCallback } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { formatCurrency } from '@/lib/currency';
import { toast } from 'sonner';
import type {
  Contact,
  Tag,
  ContactNote,
  CustomField,
  Deal,
  MessageTemplate,
} from '@/types';
import {
  TemplatePicker,
  type TemplateSendValues,
} from '@/components/inbox/template-picker';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  Phone,
  Mail,
  Building2,
  Copy,
  Check,
  Loader2,
  Plus,
  Trash2,
  Save,
  DollarSign,
  LayoutTemplate,
  ShoppingBag,
} from 'lucide-react';
import { isForbiddenContactTag } from '@/lib/orders/create-order';
import { CANONICAL_CUSTOM_FIELDS } from '@/lib/orders/custom-fields';
import { formatOrderSummary } from '@/lib/orders/order-history';

const SYSTEM_CUSTOM_FIELD_SET = new Set<string>(CANONICAL_CUSTOM_FIELDS);
const VALID_ORDER_STATUSES = new Set(['paid', 'payment_approved', 'completed']);

interface ContactDetailViewProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contactId: string | null;
  onUpdated: () => void;
}

export function ContactDetailView({
  open,
  onOpenChange,
  contactId,
  onUpdated,
}: ContactDetailViewProps) {
  const supabase = createClient();
  const { accountId, defaultCurrency } = useAuth();

  const [contact, setContact] = useState<Contact | null>(null);
  const [loading, setLoading] = useState(false);
  const [copiedPhone, setCopiedPhone] = useState(false);

  // Send template — lets the business initiate (or re-open) a conversation
  // with this contact by sending an approved template. The send route
  // find-or-creates the conversation, so no inbound message is required.
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [sendingTemplate, setSendingTemplate] = useState(false);

  // Details tab
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editCompany, setEditCompany] = useState('');
  const [savingDetails, setSavingDetails] = useState(false);

  // Tags tab
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [contactTagIds, setContactTagIds] = useState<string[]>([]);
  const [savingTags, setSavingTags] = useState(false);

  // Notes tab
  const [notes, setNotes] = useState<ContactNote[]>([]);
  const [newNote, setNewNote] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [loadingNotes, setLoadingNotes] = useState(false);

  // Custom fields tab
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [customValues, setCustomValues] = useState<Record<string, string>>({});
  const [savingCustom, setSavingCustom] = useState(false);
  const [loadingCustom, setLoadingCustom] = useState(false);

  // Deals tab
  const [deals, setDeals] = useState<Deal[]>([]);
  const [loadingDeals, setLoadingDeals] = useState(false);

  // Orders tab
  interface OrderHistoryItem {
    id: string;
    order_number?: string;
    total: number;
    status: string;
    delivery_kind?: string;
    delivery_address?: string;
    payment_method?: string;
    items?: Array<{ title?: string; name?: string; quantity?: number; unitPrice?: number }>;
    created_at: string;
  }
  const [orders, setOrders] = useState<OrderHistoryItem[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(false);

  const fetchOrders = useCallback(async () => {
    if (!contactId) return;
    setLoadingOrders(true);
    const { data } = await supabase
      .from('orders')
      .select('id, order_number, total, status, delivery_kind, delivery_address, payment_method, items, created_at')
      .eq('contact_id', contactId)
      .order('created_at', { ascending: false });
    setOrders((data ?? []) as OrderHistoryItem[]);
    setLoadingOrders(false);
  }, [contactId, supabase]);

  const fetchContact = useCallback(async () => {
    if (!contactId) return;
    setLoading(true);

    const { data } = await supabase
      .from('contacts')
      .select('*')
      .eq('id', contactId)
      .single();

    if (data) {
      setContact(data);
      setEditName(data.name ?? '');
      setEditPhone(data.phone);
      setEditEmail(data.email ?? '');
      setEditCompany(data.company ?? '');
    }
    setLoading(false);
  }, [contactId, supabase]);

  const fetchTags = useCallback(async () => {
    if (!contactId) return;

    const [tagsRes, contactTagsRes] = await Promise.all([
      supabase.from('tags').select('*').order('name'),
      supabase
        .from('contact_tags')
        .select('tag_id')
        .eq('contact_id', contactId),
    ]);

    if (tagsRes.data) {
      setAllTags(tagsRes.data.filter((t) => !isForbiddenContactTag(t.name)));
    }
    if (contactTagsRes.data) {
      setContactTagIds(contactTagsRes.data.map((ct) => ct.tag_id));
    }
  }, [contactId, supabase]);

  const fetchNotes = useCallback(async () => {
    if (!contactId) return;
    setLoadingNotes(true);

    const { data } = await supabase
      .from('contact_notes')
      .select('*')
      .eq('contact_id', contactId)
      .order('created_at', { ascending: false });

    if (data) setNotes(data);
    setLoadingNotes(false);
  }, [contactId, supabase]);

  const fetchCustomFields = useCallback(async () => {
    if (!contactId) return;
    setLoadingCustom(true);

    const [fieldsRes, valuesRes] = await Promise.all([
      supabase.from('custom_fields').select('*').order('field_name'),
      supabase
        .from('contact_custom_values')
        .select('*')
        .eq('contact_id', contactId),
    ]);

    if (fieldsRes.data) setCustomFields(fieldsRes.data);
    if (valuesRes.data) {
      const map: Record<string, string> = {};
      valuesRes.data.forEach((v) => {
        map[v.custom_field_id] = v.value ?? '';
      });
      setCustomValues(map);
    }
    setLoadingCustom(false);
  }, [contactId, supabase]);

  const fetchDeals = useCallback(async () => {
    if (!contactId) return;
    setLoadingDeals(true);
    const { data } = await supabase
      .from('deals')
      .select('*, stage:pipeline_stages(*)')
      .eq('contact_id', contactId)
      .order('created_at', { ascending: false });
    setDeals((data ?? []) as Deal[]);
    setLoadingDeals(false);
  }, [contactId, supabase]);

  useEffect(() => {
    if (open && contactId) {
      fetchContact();
      fetchTags();
      fetchNotes();
      fetchCustomFields();
      fetchDeals();
      fetchOrders();
    }
  }, [
    open,
    contactId,
    fetchContact,
    fetchTags,
    fetchNotes,
    fetchCustomFields,
    fetchDeals,
    fetchOrders,
  ]);

  async function copyPhone() {
    if (!contact) return;
    await navigator.clipboard.writeText(contact.phone);
    setCopiedPhone(true);
    setTimeout(() => setCopiedPhone(false), 2000);
  }

  async function saveDetails() {
    if (!contactId || !editPhone.trim()) {
      toast.error('Phone number is required');
      return;
    }

    setSavingDetails(true);
    const { error } = await supabase
      .from('contacts')
      .update({
        name: editName.trim() || null,
        phone: editPhone.trim(),
        email: editEmail.trim() || null,
        company: editCompany.trim() || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', contactId);

    if (error) {
      toast.error('Failed to update contact');
    } else {
      toast.success('Contact updated');
      fetchContact();
      onUpdated();
    }
    setSavingDetails(false);
  }

  async function toggleTag(tagId: string) {
    if (!contactId) return;
    setSavingTags(true);

    const isSelected = contactTagIds.includes(tagId);

    if (isSelected) {
      const { error } = await supabase
        .from('contact_tags')
        .delete()
        .eq('contact_id', contactId)
        .eq('tag_id', tagId);
      if (!error) {
        setContactTagIds((prev) => prev.filter((id) => id !== tagId));
        onUpdated();
      }
    } else {
      const { error } = await supabase
        .from('contact_tags')
        .insert({ contact_id: contactId, tag_id: tagId });
      if (!error) {
        setContactTagIds((prev) => [...prev, tagId]);
        onUpdated();
      }
    }
    setSavingTags(false);
  }

  async function addNote() {
    if (!contactId || !newNote.trim()) return;
    setSavingNote(true);

    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;
    if (!user || !accountId) {
      toast.error('Not authenticated');
      setSavingNote(false);
      return;
    }

    const { error } = await supabase.from('contact_notes').insert({
      contact_id: contactId,
      account_id: accountId,
      user_id: user.id,
      note_text: newNote.trim(),
    });

    if (error) {
      toast.error('Failed to add note');
    } else {
      setNewNote('');
      fetchNotes();
      toast.success('Note added');
    }
    setSavingNote(false);
  }

  async function deleteNote(noteId: string) {
    const { error } = await supabase
      .from('contact_notes')
      .delete()
      .eq('id', noteId);

    if (error) {
      toast.error('Failed to delete note');
    } else {
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
      toast.success('Note deleted');
    }
  }

  async function saveCustomFields() {
    if (!contactId) return;
    const editableFields = customFields.filter(
      (f) => !SYSTEM_CUSTOM_FIELD_SET.has(f.field_name)
    );
    if (editableFields.length === 0) return;
    setSavingCustom(true);

    try {
      const editableIds = editableFields.map((f) => f.id);
      await supabase
        .from('contact_custom_values')
        .delete()
        .eq('contact_id', contactId)
        .in('custom_field_id', editableIds);

      const rows = editableFields
        .map((f) => ({
          contact_id: contactId,
          custom_field_id: f.id,
          value: (customValues[f.id] ?? '').trim(),
        }))
        .filter((r) => r.value.length > 0);

      if (rows.length > 0) {
        const { error } = await supabase
          .from('contact_custom_values')
          .insert(rows);
        if (error) throw error;
      }

      toast.success('Custom fields saved');
    } catch {
      toast.error('Failed to save custom fields');
    }
    setSavingCustom(false);
  }

  async function handleSendTemplate(
    template: MessageTemplate,
    values: TemplateSendValues
  ) {
    if (!contactId) return;
    setSendingTemplate(true);
    try {
      const res = await fetch('/api/whatsapp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // No conversation_id — the route find-or-creates one for this
          // contact, mirroring the inbox template-send payload otherwise.
          contact_id: contactId,
          message_type: 'template',
          template_name: template.name,
          template_language: template.language,
          template_message_params: {
            body: values.body,
            headerText: values.headerText,
            buttonParams: values.buttonParams,
          },
          template_params: values.body,
        }),
      });

      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        const reason = payload?.error || `HTTP ${res.status}`;
        toast.error(`Failed to send template: ${reason}`);
        return;
      }

      toast.success(`Template "${template.name}" sent`);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'network error';
      toast.error(`Failed to send template: ${reason}`);
    } finally {
      setSendingTemplate(false);
    }
  }

  function getInitials(name?: string | null) {
    if (!name) return '?';
    return name
      .split(' ')
      .map((w) => w[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  }

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="bg-popover border-border text-popover-foreground w-full p-0 sm:max-w-lg"
        >
          {loading || !contact ? (
            <div className="flex h-full items-center justify-center">
              <Loader2 className="text-primary size-6 animate-spin" />
            </div>
          ) : (
            <div className="flex h-full flex-col">
              {/* Header */}
              <SheetHeader className="border-border/50 border-b p-4">
                <div className="flex items-center gap-3">
                  <Avatar className="bg-muted border-border size-12 border">
                    <AvatarFallback className="bg-primary/10 text-primary text-sm font-medium">
                      {getInitials(contact.name)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <SheetTitle className="text-popover-foreground truncate">
                        {contact.name || 'Unknown'}
                      </SheetTitle>
                      {(() => {
                        const totalPedidosField = customFields.find(
                          (f) => f.field_name === 'total_pedidos'
                        );
                        const fromField = totalPedidosField
                          ? Number(customValues[totalPedidosField.id] ?? 0)
                          : 0;
                        const validOrders = orders.filter((o) =>
                          VALID_ORDER_STATUSES.has(o.status)
                        ).length;
                        const totalValid = Math.max(
                          Number.isFinite(fromField) ? fromField : 0,
                          validOrders
                        );
                        return totalValid >= 2 ? (
                          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-500">
                            Cliente Recorrente ({totalValid} pedidos)
                          </span>
                        ) : null;
                      })()}
                    </div>
                    <SheetDescription className="text-muted-foreground mt-0.5 text-xs">
                      Contact details
                    </SheetDescription>
                    <div className="text-muted-foreground mt-1.5 flex flex-wrap items-center gap-3 text-xs">
                      <button
                        onClick={copyPhone}
                        className="hover:text-primary flex cursor-pointer items-center gap-1 transition-colors"
                      >
                        <Phone className="size-3" />
                        {contact.phone}
                        {copiedPhone ? (
                          <Check className="text-primary size-3" />
                        ) : (
                          <Copy className="size-3" />
                        )}
                      </button>
                      {contact.email && (
                        <span className="flex items-center gap-1">
                          <Mail className="size-3" />
                          {contact.email}
                        </span>
                      )}
                      {contact.company && (
                        <span className="flex items-center gap-1">
                          <Building2 className="size-3" />
                          {contact.company}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="mt-3">
                  <Button
                    size="sm"
                    onClick={() => setTemplatePickerOpen(true)}
                    disabled={sendingTemplate}
                    className="bg-primary text-primary-foreground hover:bg-primary/90"
                  >
                    {sendingTemplate ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <LayoutTemplate className="size-4" />
                    )}
                    Send template
                  </Button>
                </div>
              </SheetHeader>

              {/* Tabs */}
              <Tabs
                defaultValue="details"
                className="flex min-h-0 flex-1 flex-col"
              >
                <TabsList className="bg-muted/50 border-border mx-4 mt-3 border-b">
                  <TabsTrigger
                    value="details"
                    className="data-active:bg-muted data-active:text-primary text-muted-foreground"
                  >
                    Details
                  </TabsTrigger>
                  <TabsTrigger
                    value="tags"
                    className="data-active:bg-muted data-active:text-primary text-muted-foreground"
                  >
                    Tags
                  </TabsTrigger>
                  <TabsTrigger
                    value="notes"
                    className="data-active:bg-muted data-active:text-primary text-muted-foreground"
                  >
                    Notes
                  </TabsTrigger>
                  <TabsTrigger
                    value="custom"
                    className="data-active:bg-muted data-active:text-primary text-muted-foreground"
                  >
                    Custom Fields
                  </TabsTrigger>
                  <TabsTrigger
                    value="deals"
                    className="data-active:bg-muted data-active:text-primary text-muted-foreground"
                  >
                    Deals
                  </TabsTrigger>
                  <TabsTrigger
                    value="orders"
                    className="data-active:bg-muted data-active:text-primary text-muted-foreground"
                  >
                    Pedidos ({orders.length})
                  </TabsTrigger>
                </TabsList>

                {/* Details Tab */}
                <TabsContent
                  value="details"
                  className="flex-1 overflow-y-auto px-4 py-3"
                >
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <Label className="text-muted-foreground text-xs">
                        Name
                      </Label>
                      <Input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="bg-muted border-border text-foreground h-8 text-sm"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-muted-foreground text-xs">
                        Phone <span className="text-red-400">*</span>
                      </Label>
                      <Input
                        value={editPhone}
                        onChange={(e) => setEditPhone(e.target.value)}
                        className="bg-muted border-border text-foreground h-8 text-sm"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-muted-foreground text-xs">
                        Email
                      </Label>
                      <Input
                        value={editEmail}
                        onChange={(e) => setEditEmail(e.target.value)}
                        className="bg-muted border-border text-foreground h-8 text-sm"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-muted-foreground text-xs">
                        Company
                      </Label>
                      <Input
                        value={editCompany}
                        onChange={(e) => setEditCompany(e.target.value)}
                        className="bg-muted border-border text-foreground h-8 text-sm"
                      />
                    </div>
                    <Button
                      onClick={saveDetails}
                      disabled={savingDetails}
                      className="bg-primary hover:bg-primary/90 text-primary-foreground w-full"
                      size="sm"
                    >
                      {savingDetails ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Save className="size-3.5" />
                      )}
                      Save Changes
                    </Button>
                  </div>
                </TabsContent>

                {/* Tags Tab */}
                <TabsContent
                  value="tags"
                  className="flex-1 overflow-y-auto px-4 py-3"
                >
                  <div className="space-y-3">
                    <p className="text-muted-foreground text-xs">
                      Click a tag to add or remove it from this contact.
                    </p>
                    {allTags.length === 0 ? (
                      <p className="text-muted-foreground text-sm">
                        No tags available. Create tags in Settings.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {allTags.map((tag) => {
                          const selected = contactTagIds.includes(tag.id);
                          return (
                            <button
                              key={tag.id}
                              onClick={() => toggleTag(tag.id)}
                              disabled={savingTags}
                              className={`inline-flex cursor-pointer items-center rounded-full px-3 py-1 text-xs font-medium transition-all ${
                                selected
                                  ? 'ring-primary ring-offset-border ring-2 ring-offset-1'
                                  : 'opacity-50 hover:opacity-80'
                              }`}
                              style={{
                                backgroundColor: tag.color + '20',
                                color: tag.color,
                              }}
                            >
                              {selected && <Check className="mr-1 size-3" />}
                              {tag.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </TabsContent>

                {/* Notes Tab */}
                <TabsContent
                  value="notes"
                  className="flex min-h-0 flex-1 flex-col px-4 py-3"
                >
                  <div className="mb-3 space-y-2">
                    <Textarea
                      value={newNote}
                      onChange={(e) => setNewNote(e.target.value)}
                      placeholder="Write a note..."
                      className="bg-muted border-border text-foreground placeholder:text-muted-foreground min-h-[60px] resize-none text-sm"
                    />
                    <Button
                      onClick={addNote}
                      disabled={!newNote.trim() || savingNote}
                      className="bg-primary hover:bg-primary/90 text-primary-foreground"
                      size="sm"
                    >
                      {savingNote ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Plus className="size-3.5" />
                      )}
                      Add Note
                    </Button>
                  </div>

                  <div className="flex-1 space-y-2 overflow-y-auto">
                    {loadingNotes ? (
                      <div className="flex items-center justify-center py-8">
                        <Loader2 className="text-muted-foreground size-5 animate-spin" />
                      </div>
                    ) : notes.length === 0 ? (
                      <p className="text-muted-foreground py-8 text-center text-sm">
                        No notes yet.
                      </p>
                    ) : (
                      notes.map((note) => (
                        <div
                          key={note.id}
                          className="bg-muted/50 border-border/50 group rounded-lg border p-3"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-muted-foreground flex-1 text-sm whitespace-pre-wrap">
                              {note.note_text}
                            </p>
                            <button
                              onClick={() => deleteNote(note.id)}
                              className="text-muted-foreground shrink-0 cursor-pointer opacity-0 transition-all group-hover:opacity-100 hover:text-red-400"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          </div>
                          <p className="text-muted-foreground mt-1.5 text-xs">
                            {new Date(note.created_at).toLocaleDateString(
                              'en-US',
                              {
                                month: 'short',
                                day: 'numeric',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              }
                            )}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </TabsContent>

                {/* Custom Fields Tab */}
                <TabsContent
                  value="custom"
                  className="flex-1 overflow-y-auto px-4 py-3"
                >
                  {loadingCustom ? (
                    <div className="flex items-center justify-center py-8">
                      <Loader2 className="text-muted-foreground size-5 animate-spin" />
                    </div>
                  ) : customFields.length === 0 ? (
                    <p className="text-muted-foreground py-8 text-center text-sm">
                      No custom fields defined. Create them in Settings.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {customFields.map((field) => {
                        const isSystemField = SYSTEM_CUSTOM_FIELD_SET.has(
                          field.field_name
                        );
                        return (
                          <div key={field.id} className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <Label className="text-muted-foreground text-xs">
                                {field.field_name}
                              </Label>
                              {isSystemField && (
                                <span className="text-muted-foreground text-[10px]">
                                  Somente leitura
                                </span>
                              )}
                            </div>
                            <Input
                              value={customValues[field.id] ?? ''}
                              readOnly={isSystemField}
                              disabled={isSystemField}
                              onChange={(e) => {
                                if (isSystemField) return;
                                setCustomValues((prev) => ({
                                  ...prev,
                                  [field.id]: e.target.value,
                                }));
                              }}
                              placeholder={
                                isSystemField
                                  ? 'Preenchido automaticamente pelo sistema'
                                  : `Enter ${field.field_name}...`
                              }
                              className="bg-muted border-border text-foreground placeholder:text-muted-foreground h-8 text-sm disabled:opacity-80"
                            />
                          </div>
                        );
                      })}
                      {customFields.some(
                        (f) => !SYSTEM_CUSTOM_FIELD_SET.has(f.field_name)
                      ) && (
                        <Button
                          onClick={saveCustomFields}
                          disabled={savingCustom}
                          className="bg-primary hover:bg-primary/90 text-primary-foreground w-full"
                          size="sm"
                        >
                          {savingCustom ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Save className="size-3.5" />
                          )}
                          Save Custom Fields
                        </Button>
                      )}
                    </div>
                  )}
                </TabsContent>

                {/* Orders Tab */}
                <TabsContent
                  value="orders"
                  className="flex-1 overflow-y-auto px-4 py-3"
                >
                  {loadingOrders ? (
                    <div className="flex items-center justify-center py-8">
                      <Loader2 className="text-primary size-5 animate-spin" />
                    </div>
                  ) : orders.length === 0 ? (
                    <div className="text-muted-foreground flex flex-col items-center justify-center py-8 text-center text-xs">
                      <ShoppingBag className="mb-2 size-8 opacity-40" />
                      <p>Nenhum pedido registrado para este contato.</p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {orders.map((ord) => {
                        const itemsList = formatOrderSummary(ord.items);
                        const dateFormatted = ord.created_at
                          ? new Date(ord.created_at).toLocaleString('pt-BR', {
                              dateStyle: 'short',
                              timeStyle: 'short',
                            })
                          : '';
                        const isPaid = VALID_ORDER_STATUSES.has(ord.status);
                        const isPending = ord.status === 'pending';

                        return (
                          <div
                            key={ord.id}
                            className="border-border bg-muted/40 rounded-lg border p-3 text-xs"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <span className="text-foreground font-semibold">
                                  {ord.order_number || `#${ord.id.slice(0, 8)}`}
                                </span>
                                <span className="text-muted-foreground ml-2">
                                  {dateFormatted}
                                </span>
                              </div>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                  isPaid
                                    ? 'bg-emerald-500/10 text-emerald-500'
                                    : isPending
                                      ? 'bg-amber-500/10 text-amber-500'
                                      : 'bg-muted text-muted-foreground'
                                }`}
                              >
                                {isPaid
                                  ? 'Pago'
                                  : isPending
                                    ? 'Aguardando Pagamento'
                                    : ord.status}
                              </span>
                            </div>

                            {itemsList && (
                              <p className="text-foreground/90 mt-2 font-medium">
                                {itemsList}
                              </p>
                            )}

                            <div className="border-border/60 text-muted-foreground mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-[11px]">
                              <div>
                                <span>
                                  Modalidade:{' '}
                                  <strong className="text-foreground">
                                    {ord.delivery_kind === 'retirada'
                                      ? 'Retirada no balcão'
                                      : 'Entrega'}
                                  </strong>
                                </span>
                                {ord.delivery_address && (
                                  <p className="text-muted-foreground mt-0.5 truncate max-w-[260px]">
                                    📍 {ord.delivery_address}
                                  </p>
                                )}
                              </div>
                              <span className="text-foreground text-xs font-bold">
                                {formatCurrency(
                                  ord.total ?? 0,
                                  defaultCurrency
                                )}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </TabsContent>

                {/* Deals Tab */}
                <TabsContent
                  value="deals"
                  className="flex-1 overflow-y-auto px-4 py-3"
                >
                  {loadingDeals ? (
                    <div className="flex items-center justify-center py-8">
                      <Loader2 className="text-primary size-5 animate-spin" />
                    </div>
                  ) : deals.length === 0 ? (
                    <p className="text-muted-foreground text-xs">
                      No deals yet
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {deals.map((deal) => (
                        <div
                          key={deal.id}
                          className="border-border bg-muted/50 rounded-lg border p-3"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-foreground text-sm font-medium">
                              {deal.title}
                            </p>
                            {deal.stage && (
                              <span
                                className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                                style={{
                                  backgroundColor: `${deal.stage.color}20`,
                                  color: deal.stage.color,
                                }}
                              >
                                {deal.stage.name}
                              </span>
                            )}
                          </div>
                          <div className="text-muted-foreground mt-1.5 flex items-center justify-between text-xs">
                            <span className="flex items-center gap-1">
                              <DollarSign className="size-3" />
                              {formatCurrency(
                                deal.value ?? 0,
                                deal.currency || defaultCurrency
                              )}
                            </span>
                            {deal.status && deal.status !== 'open' && (
                              <span
                                className={
                                  deal.status === 'won'
                                    ? 'text-primary'
                                    : 'text-red-400'
                                }
                              >
                                {deal.status}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </TabsContent>

                {/* Orders Tab */}
                <TabsContent
                  value="orders"
                  className="flex-1 overflow-y-auto px-4 py-3"
                >
                  {loadingOrders ? (
                    <div className="flex items-center justify-center py-8">
                      <Loader2 className="text-primary size-5 animate-spin" />
                    </div>
                  ) : orders.length === 0 ? (
                    <div className="text-muted-foreground flex flex-col items-center justify-center py-8 text-center text-xs">
                      <ShoppingBag className="mb-2 size-8 opacity-40" />
                      <p>Nenhum pedido registrado para este contato.</p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {orders.map((ord) => {
                        const itemsList = formatOrderSummary(ord.items);
                        const dateFormatted = ord.created_at
                          ? new Date(ord.created_at).toLocaleString('pt-BR', {
                              dateStyle: 'short',
                              timeStyle: 'short',
                            })
                          : '';
                        const isPaid = VALID_ORDER_STATUSES.has(ord.status);
                        const isPending = ord.status === 'pending';

                        return (
                          <div
                            key={ord.id}
                            className="border-border bg-muted/40 rounded-lg border p-3 text-xs"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <span className="text-foreground font-semibold">
                                  {ord.order_number || `#${ord.id.slice(0, 8)}`}
                                </span>
                                <span className="text-muted-foreground ml-2">
                                  {dateFormatted}
                                </span>
                              </div>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                  isPaid
                                    ? 'bg-emerald-500/10 text-emerald-500'
                                    : isPending
                                      ? 'bg-amber-500/10 text-amber-500'
                                      : 'bg-muted text-muted-foreground'
                                }`}
                              >
                                {isPaid
                                  ? 'Pago'
                                  : isPending
                                    ? 'Aguardando Pagamento'
                                    : ord.status}
                              </span>
                            </div>

                            {itemsList && (
                              <p className="text-foreground/90 mt-2 font-medium">
                                {itemsList}
                              </p>
                            )}

                            <div className="border-border/60 text-muted-foreground mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-[11px]">
                              <div>
                                <span>
                                  Modalidade:{' '}
                                  <strong className="text-foreground">
                                    {ord.delivery_kind === 'retirada'
                                      ? 'Retirada no balcão'
                                      : 'Entrega'}
                                  </strong>
                                </span>
                                {ord.delivery_address && (
                                  <p className="text-muted-foreground mt-0.5 truncate max-w-[260px]">
                                    📍 {ord.delivery_address}
                                  </p>
                                )}
                              </div>
                              <span className="text-foreground text-xs font-bold">
                                {formatCurrency(
                                  ord.total ?? 0,
                                  defaultCurrency
                                )}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </TabsContent>
              </Tabs>
            </div>
          )}
        </SheetContent>
      </Sheet>
      <TemplatePicker
        open={templatePickerOpen}
        onOpenChange={setTemplatePickerOpen}
        onSelect={handleSendTemplate}
      />
    </>
  );
}
