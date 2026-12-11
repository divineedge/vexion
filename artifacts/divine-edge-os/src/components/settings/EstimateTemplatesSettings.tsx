import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  useListEstimateTemplates, getListEstimateTemplatesQueryKey,
  useCreateEstimateTemplate, useUpdateEstimateTemplate, useDeleteEstimateTemplate,
  useDuplicateEstimateTemplate,
  useGetTenantSettings, getGetTenantSettingsQueryKey,
  useUpdateTenantSettings,
} from '@workspace/api-client-react';
import { PreviewActions, SAMPLE_NOTICE } from '@/components/documents/PreviewActions';
import { EstimateDocument } from '@/components/documents/EstimateDocument';
import { buildEstimatePrintDocument } from '@/lib/printUtils';
import { buildPreviewEstimate } from '@/lib/documentPreview';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Separator } from '@/components/ui/separator';
import { toast } from 'sonner';
import { Plus, Trash2, FileText, Copy, AlignLeft } from 'lucide-react';
import { estimateLinePayload, lineSaveError } from '@/lib/lineEntry';
import { TemplateLinesEditor, emptyTemplateLine, templateLineFromStored, type TemplateLine } from '@/components/billing/TemplateLinesEditor';

function lineTotal(item: TemplateLine) {
  const base = item.qty * item.unitPrice;
  if (item.kind === 'custom') return base;
  return base * (1 + item.markup / 100) * (1 - item.discount / 100);
}

const EMPTY_FORM = { name: '', description: '', introText: '', termsText: '' };

export default function EstimateTemplatesSettings() {
  const qc = useQueryClient();
  const [sheetMode, setSheetMode] = useState<'create' | 'edit' | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [lineItems, setLineItems] = useState<TemplateLine[]>([emptyTemplateLine()]);

  const { data: templates, isLoading } = useListEstimateTemplates({
    query: { queryKey: getListEstimateTemplatesQueryKey() },
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: getListEstimateTemplatesQueryKey() });
  const createMutation = useCreateEstimateTemplate();
  const updateMutation = useUpdateEstimateTemplate();
  const deleteMutation = useDeleteEstimateTemplate();
  const duplicateMutation = useDuplicateEstimateTemplate();

  const { data: settings } = useGetTenantSettings({ query: { queryKey: getGetTenantSettingsQueryKey() } });
  const updateSettings = useUpdateTenantSettings();
  const currentDefault = settings?.defaultEstimateTemplateId ?? null;
  const previewEstimate = () => buildPreviewEstimate({
    lineItems: lineItems.filter(i => i.description.trim() || i.unitPrice),
    notes: form.introText,
    termsText: form.termsText,
    expiryDays: (settings as any)?.estimateExpiryDays ?? 30,
    tenantId: (settings as any)?.tenantId ?? null,
  });

  const openCreate = () => {
    setForm({ ...EMPTY_FORM, termsText: settings?.defaultEstimateTerms ?? '' });
    setLineItems([emptyTemplateLine()]);
    setSelectedId(null);
    setSheetMode('create');
  };

  const openEdit = (t: NonNullable<typeof templates>[number]) => {
    const allItems: any[] = (t.lineItems as any[]) ?? [];
    const introItem = allItems.find((i: any) => i.type === 'text_block' && i.role === 'intro');
    const termsItem = allItems.find((i: any) => i.type === 'text_block' && i.role === 'terms');
    const items = allItems.map(templateLineFromStored).filter((item): item is TemplateLine => !!item);

    setForm({
      name: t.name,
      description: t.description ?? '',
      introText: introItem?.content ?? '',
      termsText: t.termsText ?? termsItem?.content ?? '',
    });
    setSelectedId(t.id);
    setLineItems(items.length > 0 ? items : [emptyTemplateLine()]);
    setSheetMode('edit');
  };

  const handleDuplicate = (t: NonNullable<typeof templates>[number], e: React.MouseEvent) => {
    e.stopPropagation();
    duplicateMutation.mutate({ id: t.id }, {
      onSuccess: (copy) => {
        toast.success('Template duplicated');
        invalidate();
        openEdit(copy as NonNullable<typeof templates>[number]);
      },
      onError: () => toast.error('Failed to duplicate template'),
    });
  };

  const subtotal = lineItems.filter(i => !i.isOptional).reduce((sum, i) => sum + lineTotal(i), 0);

  const handleSave = () => {
    if (!form.name.trim()) {
      toast.error('Template name is required');
      return;
    }
    const lineError = lineSaveError(lineItems);
    if (lineError) { toast.error(lineError); return; }

    const textBlocks: any[] = [];
    if (form.introText.trim()) {
      textBlocks.push({ id: `intro-${Date.now()}`, type: 'text_block', role: 'intro', content: form.introText.trim(), description: '', qty: 1, unitPrice: 0, markup: 0, discount: 0, isOptional: false });
    }
    if (form.termsText.trim()) {
      textBlocks.push({ id: `terms-${Date.now()}`, type: 'text_block', role: 'terms', content: form.termsText.trim(), description: '', qty: 1, unitPrice: 0, markup: 0, discount: 0, isOptional: false });
    }

    const payload = {
      name: form.name.trim(),
      description: form.description.trim() || undefined,
      termsText: form.termsText.trim() === '' ? '' : form.termsText,
      lineItems: [
        ...textBlocks,
        ...lineItems.filter(i => i.description.trim() || i.serviceId || i.inventoryItemId || i.catalogId || i.kind === 'custom').map(i => estimateLinePayload(i)),
      ],
    };

    if (sheetMode === 'create') {
      createMutation.mutate({ data: payload }, {
        onSuccess: () => {
          toast.success('Estimate template created');
          invalidate();
          setSheetMode(null);
        },
        onError: () => toast.error('Failed to create estimate template'),
      });
    } else if (sheetMode === 'edit' && selectedId != null) {
      updateMutation.mutate({ id: selectedId, data: payload }, {
        onSuccess: () => {
          toast.success('Estimate template updated');
          invalidate();
          setSheetMode(null);
        },
        onError: () => toast.error('Failed to update estimate template'),
      });
    }
  };

  const [deleteTemplatePending, setDeleteTemplatePending] = useState(false);

  const handleDelete = () => {
    if (selectedId == null) return;
    if (!deleteTemplatePending) { setDeleteTemplatePending(true); return; }
    setDeleteTemplatePending(false);
    deleteMutation.mutate({ id: selectedId }, {
      onSuccess: () => {
        toast.success('Estimate template deleted');
        invalidate();
        qc.invalidateQueries({ queryKey: getGetTenantSettingsQueryKey() });
        setSheetMode(null);
        setDeleteTemplatePending(false);
      },
      onError: () => { toast.error('Failed to delete estimate template'); setDeleteTemplatePending(false); },
    });
  };

  const handleDefaultChange = (value: string) => {
    const id = value === '' ? null : parseInt(value, 10);
    updateSettings.mutate(
      { data: { defaultEstimateTemplateId: id } },
      {
        onSuccess: () => {
          toast.success(id ? 'Default estimate template updated' : 'Default estimate template cleared');
          qc.invalidateQueries({ queryKey: getGetTenantSettingsQueryKey() });
        },
        onError: () => toast.error('Failed to update default template'),
      },
    );
  };

  return (
    <div className="space-y-4">
      {(templates ?? []).length > 0 && (
        <Card>
          <CardContent className="pt-5 pb-5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium">Default Estimate Template</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Applied when staff open a new estimate. Staff can pick a different template on that estimate.
                </p>
              </div>
              <select
                className="h-9 rounded-md border border-input bg-background px-3 text-sm min-w-48"
                data-testid="select-default-estimate-template"
                value={currentDefault ?? ''}
                onChange={event => handleDefaultChange(event.target.value)}
                disabled={updateSettings.isPending}
              >
                <option value="">None — no default</option>
                {(templates ?? []).map(t => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </div>
          </CardContent>
        </Card>
      )}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold">Estimate Templates</h3>
          <p className="text-sm text-muted-foreground">
            Pre-build common quote line items so staff can apply a template and send a quote in seconds.
          </p>
        </div>
        <Button size="sm" className="gap-2" onClick={openCreate}>
          <Plus className="w-4 h-4" /> Add Template
        </Button>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Template Name</TableHead>
                <TableHead>Description</TableHead>
                <TableHead className="text-right">Items</TableHead>
                <TableHead className="text-right">Est. Total</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">Loading...</TableCell>
                </TableRow>
              ) : (templates ?? []).length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-12 text-center text-muted-foreground">
                    <FileText className="w-8 h-8 mx-auto mb-2 opacity-30" />
                    No estimate templates yet. Create one to speed up quoting.
                  </TableCell>
                </TableRow>
              ) : (templates ?? []).map(t => {
                const items = ((t.lineItems as unknown[]) ?? []).map(templateLineFromStored).filter((item): item is TemplateLine => !!item);
                const total = items.filter(i => !i.isOptional).reduce((sum, i) => sum + lineTotal(i), 0);
                const optionalCount = items.filter(i => i.isOptional).length;
                return (
                  <TableRow
                    key={t.id}
                    className="cursor-pointer hover:bg-muted/50"
                    onClick={() => openEdit(t)}
                  >
                    <TableCell className="font-medium">
                      {t.name}
                      {currentDefault === t.id && <span className="ml-2 text-xs text-violet-700">Default</span>}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-xs truncate">
                      {t.description || '—'}
                    </TableCell>
                    <TableCell className="text-right text-sm">
                      {items.length}
                      {optionalCount > 0 && (
                        <span className="ml-1 text-xs text-amber-600">+{optionalCount} optional</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-medium">
                      ${total.toFixed(2)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 w-8 p-0 text-muted-foreground hover:text-foreground"
                        onClick={(e) => handleDuplicate(t, e)}
                        disabled={duplicateMutation.isPending}
                        title="Duplicate template"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Sheet open={sheetMode !== null} onOpenChange={open => { if (!open) { setSheetMode(null); setDeleteTemplatePending(false); } }}>
        <SheetContent className="w-full sm:max-w-[66vw] overflow-y-auto">
          <SheetHeader className="pb-4">
            <SheetTitle>
              {sheetMode === 'create' ? 'Add Estimate Template' : 'Edit Estimate Template'}
            </SheetTitle>
            <SheetDescription>
              Define a reusable set of line items. Staff can apply this template when creating a new estimate.
            </SheetDescription>
          </SheetHeader>
          <div className="sticky top-0 z-10 -mx-6 px-6 py-2 mb-3 bg-background/95 backdrop-blur border-b flex justify-end">
            <PreviewActions
              title={`Template preview: ${form.name || 'Untitled'}`}
              sampleNotice={SAMPLE_NOTICE}
              renderCustomerView={() => <EstimateDocument estimate={previewEstimate() as any} settings={settings as any} preview />}
              buildPrintDocument={() => buildEstimatePrintDocument(previewEstimate() as Record<string, unknown>, (settings ?? {}) as Record<string, unknown>)}
              testIdPrefix="estimate-template-preview"
            />
          </div>

          <div className="space-y-5 pb-8">
            {/* Name & description */}
            <div className="space-y-1.5">
              <label className="text-sm font-medium">
                Template Name <span className="text-destructive">*</span>
              </label>
              <Input
                title="Name used to identify this estimate template in the list"
                placeholder="e.g. Lawn Mow Quote, Hedge Trim Quote"
                value={form.name}
                onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Description</label>
              <Textarea
                rows={2}
                title="Optional description of when or how to use this template"
                placeholder="Optional — describe when to use this template."
                value={form.description}
                onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
              />
            </div>

            <Separator />

            {/* Intro / Header section */}
            <div className="space-y-1.5">
              <label className="text-sm font-medium flex items-center gap-1.5">
                <AlignLeft className="w-3.5 h-3.5 text-muted-foreground" />
                Intro / Header Text
              </label>
              <Textarea
                rows={3}
                title="Opening paragraph shown at the top of the estimate"
                placeholder="Opening paragraph shown at the top of the estimate — e.g. 'Thank you for the opportunity to serve your property…'"
                value={form.introText}
                onChange={e => setForm(f => ({ ...f, introText: e.target.value }))}
              />
            </div>

            <Separator />

            <TemplateLinesEditor lines={lineItems} onChange={setLineItems} mode="estimate" testIdPrefix="estimate-template" />
            <div className="flex justify-end pt-1">
              <div className="text-right">
                <p className="text-xs text-muted-foreground">Template Subtotal (required items)</p>
                <p className="text-lg font-bold" data-testid="estimate-template-subtotal">${subtotal.toFixed(2)}</p>
              </div>
            </div>

            <Separator />

            {/* Terms & Conditions section */}
            <div className="space-y-1.5">
              <label className="text-sm font-medium flex items-center gap-1.5">
                <AlignLeft className="w-3.5 h-3.5 text-muted-foreground" />
                Terms &amp; Conditions
              </label>
              <Textarea
                rows={4}
                title="Terms and conditions shown at the bottom of this estimate"
                placeholder="Terms shown at the bottom — e.g. payment due upon completion, cancellation policy, warranty…"
                value={form.termsText}
                onChange={e => setForm(f => ({ ...f, termsText: e.target.value }))}
              />
            </div>

            <Separator />

            {sheetMode === 'edit' && selectedId != null && (
              <Button
                variant={deleteTemplatePending ? 'destructive' : 'ghost'}
                title="Delete this estimate template — this cannot be undone"
                className={deleteTemplatePending ? 'w-full gap-2' : 'text-destructive hover:text-destructive w-full gap-2'}
                onClick={handleDelete}
                disabled={deleteMutation.isPending}
              >
                <Trash2 className="w-4 h-4" />
                {deleteTemplatePending ? 'Confirm delete?' : 'Delete Template'}
              </Button>
            )}

            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => setSheetMode(null)}>
                Cancel
              </Button>
              <Button
                onClick={handleSave}
                disabled={createMutation.isPending || updateMutation.isPending}
              >
                {createMutation.isPending || updateMutation.isPending
                  ? 'Saving...'
                  : sheetMode === 'create'
                  ? 'Create Template'
                  : 'Save Changes'}
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
