import React, { useEffect, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { CheckCircle2, FileText, Gift, Plus, Trash2, Upload } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type DiscountDoc,
  type MenuCategoryDoc,
  type MenuItemDoc,
  type RestaurantDoc,
  type UserRole,
  DEFAULT_RESTAURANT_ID,
  formatInr,
  OFFICIAL_MENU_PDF_URL,
} from '../types';
import {
  ApiResponseError,
  authedFetch,
  logAuditEvent,
  parseApiJson,
  resolveApiUrl,
} from '../services/posService';
import { extractMenuFromPdfBase64 } from '../utils/pdfMenuParser';

interface MenuManagementProps {
  restaurantId: string;
  branchId: string;
  restaurant?: RestaurantDoc | null;
  user: User;
  userRole: UserRole;
  environment: AppEnvironment;
}

interface ExtractedDraftItem {
  tempId: string;
  categoryName: string;
  name: string;
  description: string;
  price: number;
  taxRate: number;
  variants: Array<{ name: string; price: number }>;
  addons: Array<{ name: string; price: number }>;
  needsReview?: boolean;
}

const IMAGE_PRESETS = [
  { label: 'No Photo (Typographic Card)', value: '' },
  { label: 'Paneer Tikka Masala', value: '/src/assets/images/dish_paneer_tikka_1795957103552.jpg' },
  { label: 'Pune Special Veg Thali', value: '/src/assets/images/dish_maharashtrian_thali_1795957103816.jpg' },
  { label: 'Masala Dosa', value: '/src/assets/images/dish_masala_dosa_1795957103667.jpg' },
  { label: 'Veg Dum Biryani', value: '/src/assets/images/dish_veg_biryani_1795957104659.jpg' },
  { label: 'Gulab Jamun', value: '/src/assets/images/dish_gulab_jamun_1795957104712.jpg' },
];

export const MenuManagement: React.FC<MenuManagementProps> = ({
  restaurantId,
  branchId,
  restaurant,
  user,
  userRole,
  environment,
}) => {
  const [categories, setCategories] = useState<MenuCategoryDoc[]>([]);
  const [items, setItems] = useState<MenuItemDoc[]>([]);
  const [offers, setOffers] = useState<DiscountDoc[]>([]);
  const [activeTab, setActiveTab] = useState<'LIVE_MENU' | 'PDF_IMPORT' | 'OFFERS'>('PDF_IMPORT');
  const menuPdfUrl =
    restaurant?.officialMenuPdfUrl?.trim() ||
    (restaurantId === DEFAULT_RESTAURANT_ID ? OFFICIAL_MENU_PDF_URL : '');
  const hotelLabel = restaurant?.name || 'Hotel';

  // PDF Import & Verification state
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [draftItems, setDraftItems] = useState<ExtractedDraftItem[]>([]);
  const [importSource, setImportSource] = useState<string>('');
  const [showPdfPreview, setShowPdfPreview] = useState(false);
  const [lastImportRequest, setLastImportRequest] = useState<{
    sourceType: 'OFFICIAL_URL' | 'UPLOADED_PDF';
    pdfBase64?: string;
    fileName?: string;
  } | null>(null);

  // Manual Category / Dish creation
  const [newCatName, setNewCatName] = useState('');
  const [newCatOrder, setNewCatOrder] = useState(1);
  const [itemForm, setItemForm] = useState({
    categoryId: '',
    name: '',
    description: '',
    price: '',
    taxRate: '5',
    imageUrl: '',
    prepInstructions: '',
    variantsText: '',
    addonsText: '',
  });
  const [offerForm, setOfferForm] = useState({
    name: '',
    type: 'PERCENTAGE' as 'PERCENTAGE' | 'FLAT',
    value: '10',
    promoCode: '',
    minOrderAmount: '0',
    description: '',
  });
  const [statusMsg, setStatusMsg] = useState<{
    type: 'success' | 'error';
    text: string;
    retryable?: boolean;
  } | null>(null);

  useEffect(() => {
    if (!restaurantId) return;
    setDraftItems([]);
    const catQ = query(collection(db, 'menuCategories'), where('restaurantId', '==', restaurantId));
    const unsubCat = onSnapshot(
      catQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as MenuCategoryDoc))
          .sort((a, b) => a.displayOrder - b.displayOrder);
        setCategories(list);
        if (list.length > 0) {
          setItemForm((prev) =>
            prev.categoryId && list.some((c) => c.id === prev.categoryId)
              ? prev
              : { ...prev, categoryId: list[0].id }
          );
        } else {
          setItemForm((prev) => (prev.categoryId ? { ...prev, categoryId: '' } : prev));
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'menuCategories')
    );

    const itemQ = query(collection(db, 'menuItems'), where('restaurantId', '==', restaurantId));
    const unsubItems = onSnapshot(
      itemQ,
      (snap) => {
        setItems(snap.docs.map((d) => ({ id: d.id, ...d.data() } as MenuItemDoc)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'menuItems')
    );

    const offersQ = query(collection(db, 'discounts'), where('restaurantId', '==', restaurantId));
    const unsubOffers = onSnapshot(
      offersQ,
      (snap) => {
        setOffers(snap.docs.map((d) => ({ id: d.id, ...d.data() } as DiscountDoc)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'discounts')
    );

    return () => {
      unsubCat();
      unsubItems();
      unsubOffers();
    };
  }, [restaurantId]);

  async function runPdfExtraction(reqPayload: {
    sourceType: 'OFFICIAL_URL' | 'UPLOADED_PDF';
    pdfBase64?: string;
    fileName?: string;
  }) {
    if (reqPayload.sourceType === 'OFFICIAL_URL' && !menuPdfUrl) {
      setStatusMsg({
        type: 'error',
        text: 'No preset menu PDF URL configured for this hotel. Upload your menu PDF file or configure an Official Menu PDF URL in Admin Settings.',
      });
      return;
    }
    setLastImportRequest(reqPayload);
    setImporting(true);
    setImportProgress('Extracting menu PDF...');
    setStatusMsg(null);
    try {
      const resp = await authedFetch('/api/menu/import-pdf', {
        method: 'POST',
        body: JSON.stringify({
          sourceType: reqPayload.sourceType,
          pdfBase64: reqPayload.pdfBase64,
          menuPdfUrl,
          restaurantName: hotelLabel,
        }),
      });
      if (resp.status === 404) {
        throw new ApiResponseError('PDF Menu Import endpoint not found on this host.', 404, true);
      }
      const data = await parseApiJson<{
        error?: string;
        retryable?: boolean;
        source?: string;
        modelUsed?: string;
        items?: Array<Record<string, unknown>>;
      }>(resp, 'PDF Menu Import');
      if (!resp.ok) {
        setStatusMsg({
          type: 'error',
          text: data.error || 'PDF extraction failed.',
          retryable: Boolean(data.retryable) || resp.status === 503 || resp.status === 429,
        });
        return;
      }
      const mapped: ExtractedDraftItem[] = (data.items || []).map((it: Record<string, unknown>, idx: number) => ({
        tempId: `draft-${idx}-${Date.now()}`,
        categoryName: String(it.categoryName || 'General'),
        name: String(it.name || ''),
        description: String(it.description || ''),
        price: Number(it.price || 0),
        taxRate: 5,
        variants: Array.isArray(it.variants) ? (it.variants as Array<{ name: string; price: number }>) : [],
        addons: Array.isArray(it.addons) ? (it.addons as Array<{ name: string; price: number }>) : [],
        needsReview: Boolean(it.needsReview) || Number(it.price || 0) <= 0,
      }));
      setDraftItems(mapped);
      setImportSource(reqPayload.fileName || data.source || menuPdfUrl);
      const sourceText = reqPayload.fileName || `${hotelLabel} official menu PDF`;
      const modelNote = data.modelUsed ? ` (${data.modelUsed})` : '';
      setStatusMsg({
        type: 'success',
        text: `Extracted ${mapped.length} dishes from ${sourceText}${modelNote}. Verify prices below before approving.`,
      });
    } catch (err) {
      const isStaticOrUnreachable =
        (err instanceof ApiResponseError && err.isBackendUnavailable) ||
        err instanceof TypeError;

      if (
        isStaticOrUnreachable &&
        reqPayload.sourceType === 'UPLOADED_PDF' &&
        reqPayload.pdfBase64
      ) {
        try {
          const localResult = await extractMenuFromPdfBase64(reqPayload.pdfBase64, (msg) =>
            setImportProgress(msg)
          );
          if (localResult.items.length > 0) {
            const mappedLocal: ExtractedDraftItem[] = localResult.items.map((it, idx) => ({
              tempId: `draft-local-${idx}-${Date.now()}`,
              categoryName: it.categoryName || 'Menu',
              name: it.name,
              description: it.description || '',
              price: Number(it.price || 0),
              taxRate: 5,
              variants: it.variants || [],
              addons: it.addons || [],
              needsReview: Boolean(it.needsReview) || Number(it.price || 0) <= 0,
            }));
            setDraftItems(mappedLocal);
            setImportSource(reqPayload.fileName || 'Uploaded Menu PDF');
            setStatusMsg({
              type: 'success',
              text: `Extracted ${mappedLocal.length} dishes ${
                localResult.usedOcr ? 'via browser OCR (scanned PDF)' : 'from PDF text in browser'
              } across ${localResult.pageCount} page(s). Verify categories, spelling, and prices below before publishing.`,
            });
            return;
          }

          setStatusMsg({
            type: 'error',
            text:
              localResult.totalTextItems === 0
                ? 'Could not detect readable text or menu lines in this scanned PDF. Ensure the menu scan is clear, try the full-stack App URL for AI vision extraction, or add dishes manually in Live Menu.'
                : 'Scanned the PDF in browser, but no standard Dish + Price rows matched automatically. Try a clearer menu PDF or add dishes manually in Live Menu.',
          });
          return;
        } catch (localErr) {
          setStatusMsg({
            type: 'error',
            text:
              localErr instanceof Error
                ? `Could not parse PDF file in browser: ${localErr.message}`
                : 'Could not parse PDF file.',
          });
          return;
        }
      }

      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'PDF import error',
        retryable: true,
      });
    } finally {
      setImporting(false);
      setImportProgress('');
    }
  }

  async function handleImportOfficialPdf() {
    await runPdfExtraction({ sourceType: 'OFFICIAL_URL' });
  }

  async function handleUploadPdf(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      if (!isPdf) {
        setStatusMsg({
          type: 'error',
          text: 'Please choose a valid .pdf menu file.',
        });
        return;
      }
      const maxBytes = 10 * 1024 * 1024;
      if (file.size > maxBytes) {
        const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
        setStatusMsg({
          type: 'error',
          text: `Selected PDF is ${sizeMb} MB. Please compress or upload a menu PDF of 10 MB or smaller.`,
        });
        return;
      }
      const reader = new FileReader();
      const base64: string = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read PDF file.'));
        reader.readAsDataURL(file);
      });
      await runPdfExtraction({
        sourceType: 'UPLOADED_PDF',
        pdfBase64: base64,
        fileName: file.name,
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Upload failed.',
      });
    } finally {
      e.target.value = '';
    }
  }

  async function handleApproveAndPublishDraft() {
    if (draftItems.length === 0) return;
    setPublishing(true);
    setStatusMsg(null);
    try {
      // Group categories
      const catNames = Array.from(new Set(draftItems.map((d) => d.categoryName.trim() || 'Menu')));
      const catMap = new Map<string, string>();
      categories.forEach((c) => catMap.set(c.name.toLowerCase(), c.id));

      const batch = writeBatch(db);
      let orderCounter = categories.length + 1;

      for (const cname of catNames) {
        if (!catMap.has(cname.toLowerCase())) {
          const catId = `CAT-${cname.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}-${Date.now().toString(36)}`;
          catMap.set(cname.toLowerCase(), catId);
          batch.set(doc(db, 'menuCategories', catId), {
            restaurantId,
            branchId,
            name: cname,
            description: '',
            displayOrder: orderCounter++,
            isPublished: true,
            status: 'ACTIVE',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: user.uid,
          });
        }
      }

      for (const item of draftItems) {
        if (!item.name.trim()) continue;
        const catId = catMap.get(item.categoryName.trim().toLowerCase()) || Array.from(catMap.values())[0];
        const itemId = `ITEM-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
        batch.set(doc(db, 'menuItems', itemId), {
          restaurantId,
          branchId,
          categoryId: catId,
          categoryName: item.categoryName.trim(),
          name: item.name.trim(),
          description: item.description.trim(),
          price: Number(item.price || 0),
          taxRate: Number(item.taxRate ?? 5),
          imageUrl: '',
          variants: item.variants || [],
          addons: item.addons || [],
          prepInstructions: '',
          isAvailable: true,
          isSoldOut: false,
          isPublished: true,
          loyaltyEligible: true,
          source: 'OFFICIAL_PDF',
          status: 'ACTIVE',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          createdBy: user.uid,
        });
      }

      await batch.commit();
      await logAuditEvent({
        restaurantId,
        branchId,
        environment,
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: userRole,
        action: 'APPROVE_PUBLISH_PDF_MENU',
        entityType: 'menu',
        entityId: restaurantId,
        summary: `Approved and published ${draftItems.length} dishes imported from ${importSource}.`,
      });

      setDraftItems([]);
      setActiveTab('LIVE_MENU');
      setStatusMsg({ type: 'success', text: 'Verified menu approved and published to the live QR ordering portal.' });
    } catch (err) {
      setStatusMsg({ type: 'error', text: err instanceof Error ? err.message : 'Publish failed.' });
    } finally {
      setPublishing(false);
    }
  }

  async function handleAddCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!newCatName.trim()) return;
    const catId = `CAT-${Date.now().toString(36).toUpperCase()}`;
    await setDoc(doc(db, 'menuCategories', catId), {
      restaurantId,
      branchId,
      name: newCatName.trim(),
      description: '',
      displayOrder: Number(newCatOrder || 1),
      isPublished: true,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: user.uid,
    });
    setNewCatName('');
    setStatusMsg({ type: 'success', text: 'Category added.' });
  }

  async function handleAddManualItem(e: React.FormEvent) {
    e.preventDefault();
    if (!itemForm.categoryId || !itemForm.name.trim()) return;
    const cat = categories.find((c) => c.id === itemForm.categoryId);
    const variants = itemForm.variantsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((entry) => {
        const [vName, vPrice] = entry.split(':');
        return { name: (vName || '').trim(), price: Number(vPrice || 0) };
      })
      .filter((v) => v.name && v.price > 0);

    const addons = itemForm.addonsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((entry) => {
        const [aName, aPrice] = entry.split(':');
        return { name: (aName || '').trim(), price: Number(aPrice || 0) };
      })
      .filter((a) => a.name && a.price >= 0);

    const itemId = `ITEM-${Date.now().toString(36).toUpperCase()}`;
    await setDoc(doc(db, 'menuItems', itemId), {
      restaurantId,
      branchId,
      categoryId: itemForm.categoryId,
      categoryName: cat?.name || 'Menu',
      name: itemForm.name.trim(),
      description: itemForm.description.trim(),
      price: Number(itemForm.price || 0),
      taxRate: Number(itemForm.taxRate || 5),
      imageUrl: itemForm.imageUrl.trim(),
      variants,
      addons,
      prepInstructions: itemForm.prepInstructions.trim(),
      isAvailable: true,
      isSoldOut: false,
      isPublished: true,
      loyaltyEligible: true,
      source: 'MANUAL',
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: user.uid,
    });

    setItemForm((prev) => ({
      ...prev,
      name: '',
      description: '',
      price: '',
      prepInstructions: '',
      variantsText: '',
      addonsText: '',
    }));
    setStatusMsg({ type: 'success', text: 'Dish added and published to live menu.' });
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-zinc-900">Digital Menu &amp; PDF Verification</h1>
          <p className="text-sm text-zinc-500">
            Import {hotelLabel} menu PDF, verify every price, and manage live dishes without touching code
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-zinc-100 rounded-lg">
          <button
            type="button"
            onClick={() => setActiveTab('PDF_IMPORT')}
            className={`px-4 py-2 text-xs font-medium rounded-md transition-colors ${
              activeTab === 'PDF_IMPORT' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600'
            }`}
          >
            Official PDF Import &amp; Verify
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('LIVE_MENU')}
            className={`px-4 py-2 text-xs font-medium rounded-md transition-colors ${
              activeTab === 'LIVE_MENU' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600'
            }`}
          >
            Live Menu ({items.length} items)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('OFFERS')}
            className={`px-4 py-2 text-xs font-medium rounded-md transition-colors ${
              activeTab === 'OFFERS' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600'
            }`}
          >
            Offers &amp; Discounts ({offers.filter((o) => o.status === 'ACTIVE').length})
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`px-4 py-3 rounded-xl border text-sm flex flex-wrap items-center justify-between gap-3 ${
            statusMsg.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <span>{statusMsg.text}</span>
          {statusMsg.type === 'error' && statusMsg.retryable && lastImportRequest && (
            <button
              type="button"
              disabled={importing}
              onClick={() => void runPdfExtraction(lastImportRequest)}
              className="px-3.5 py-1.5 bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg shrink-0 cursor-pointer"
            >
              {importing ? 'Retrying...' : 'Retry Extraction'}
            </button>
          )}
        </div>
      )}

      {activeTab === 'PDF_IMPORT' && (
        <div className="space-y-6">
          <div className="bg-white border border-zinc-200 rounded-xl p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-zinc-900">
                  Official Menu PDF Source
                </h2>
                <p className="text-xs text-zinc-600 mt-1 break-all">
                  {menuPdfUrl ? (
                    <>
                      Primary URL: <span className="font-mono">{menuPdfUrl}</span>
                    </>
                  ) : (
                    'Upload your hotel menu PDF file below or set an Official Menu PDF URL in Admin Settings.'
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {menuPdfUrl && (
                  <button
                    type="button"
                    onClick={() => setShowPdfPreview(!showPdfPreview)}
                    className="min-h-[40px] px-4 py-2 border border-zinc-200 rounded-lg text-xs font-medium text-zinc-800 hover:bg-zinc-50 inline-flex items-center gap-2"
                  >
                    <FileText className="w-4 h-4" />
                    <span>{showPdfPreview ? 'Hide Official PDF' : 'Preview Official PDF'}</span>
                  </button>
                )}
                <label
                  className={`min-h-[40px] px-4 py-2 border border-zinc-200 rounded-lg text-xs font-medium text-zinc-800 inline-flex items-center gap-2 ${
                    importing ? 'opacity-60 cursor-wait bg-zinc-50' : 'hover:bg-zinc-50 cursor-pointer'
                  }`}
                >
                  <Upload className="w-4 h-4" />
                  <span>{importing ? importProgress || 'Extracting PDF...' : 'Upload PDF File'}</span>
                  <input
                    type="file"
                    accept="application/pdf"
                    disabled={importing}
                    className="hidden"
                    onChange={handleUploadPdf}
                  />
                </label>
                {menuPdfUrl && (
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => void handleImportOfficialPdf()}
                    className="min-h-[40px] px-5 py-2 bg-emerald-800 text-white text-xs font-semibold rounded-lg hover:bg-emerald-900 disabled:opacity-50"
                  >
                    {importing ? 'Extracting Menu PDF...' : `Extract ${hotelLabel} PDF`}
                  </button>
                )}
              </div>
            </div>

            {showPdfPreview && menuPdfUrl && (
              <div className="mt-5 border border-zinc-200 rounded-xl overflow-hidden h-[460px]">
                <iframe
                  title={`${hotelLabel} Menu PDF`}
                  src={resolveApiUrl(`/api/menu/official-pdf?url=${encodeURIComponent(menuPdfUrl)}`)}
                  className="w-full h-full"
                />
              </div>
            )}
          </div>

          {draftItems.length > 0 && (
            <div className="bg-white border border-zinc-200 rounded-xl p-6">
              <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
                <div>
                  <h3 className="font-display text-lg font-semibold text-zinc-900">
                    Verification Queue ({draftItems.length} Extracted Dishes)
                  </h3>
                  <p className="text-xs text-zinc-500">
                    Verify categories, names, and INR prices against the official PDF before publishing.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={publishing}
                  onClick={() => void handleApproveAndPublishDraft()}
                  className="min-h-[42px] px-5 py-2 bg-emerald-800 text-white text-xs font-semibold rounded-lg hover:bg-emerald-900 inline-flex items-center gap-2 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{publishing ? 'Publishing...' : 'Approve & Publish to Live Menu'}</span>
                </button>
              </div>

              <div className="overflow-x-auto max-h-[500px]">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200 text-zinc-500">
                      <th className="py-2 pr-3">Category</th>
                      <th className="py-2 pr-3">Dish Name</th>
                      <th className="py-2 pr-3">Price (₹)</th>
                      <th className="py-2 pr-3">GST %</th>
                      <th className="py-2 pr-3">Variants</th>
                      <th className="py-2 text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {draftItems.map((item, idx) => (
                      <tr key={item.tempId} className={item.needsReview ? 'bg-amber-50/50' : ''}>
                        <td className="py-2 pr-3">
                          <input
                            type="text"
                            value={item.categoryName}
                            onChange={(e) =>
                              setDraftItems((prev) =>
                                prev.map((d, i) => (i === idx ? { ...d, categoryName: e.target.value } : d))
                              )
                            }
                            className="px-2 py-1 border border-zinc-200 rounded w-36"
                          />
                        </td>
                        <td className="py-2 pr-3">
                          <input
                            type="text"
                            value={item.name}
                            onChange={(e) =>
                              setDraftItems((prev) =>
                                prev.map((d, i) => (i === idx ? { ...d, name: e.target.value } : d))
                              )
                            }
                            className="px-2 py-1 border border-zinc-200 rounded w-56"
                          />
                        </td>
                        <td className="py-2 pr-3">
                          <input
                            type="number"
                            value={item.price}
                            onChange={(e) =>
                              setDraftItems((prev) =>
                                prev.map((d, i) =>
                                  i === idx ? { ...d, price: Number(e.target.value), needsReview: false } : d
                                )
                              )
                            }
                            className="px-2 py-1 border border-zinc-200 rounded w-20 font-mono"
                          />
                        </td>
                        <td className="py-2 pr-3">
                          <input
                            type="number"
                            value={item.taxRate}
                            onChange={(e) =>
                              setDraftItems((prev) =>
                                prev.map((d, i) => (i === idx ? { ...d, taxRate: Number(e.target.value) } : d))
                              )
                            }
                            className="px-2 py-1 border border-zinc-200 rounded w-16 font-mono"
                          />
                        </td>
                        <td className="py-2 pr-3 text-zinc-600">
                          {item.variants.length > 0
                            ? item.variants.map((v) => `${v.name} (₹${v.price})`).join(', ')
                            : 'Standard'}
                        </td>
                        <td className="py-2 text-right">
                          <button
                            type="button"
                            onClick={() => setDraftItems((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1 text-zinc-400 hover:text-red-600"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'LIVE_MENU' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Category & Add Dish Panel */}
          <div className="lg:col-span-4 space-y-6">
            <form onSubmit={handleAddCategory} className="bg-white border border-zinc-200 rounded-xl p-5 space-y-3">
              <h3 className="font-display text-sm font-semibold text-zinc-900">Add Menu Category</h3>
              <input
                type="text"
                required
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                placeholder="Category name (e.g. Paneer Specials)"
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
              />
              <div className="flex items-center gap-3">
                <input
                  type="number"
                  value={newCatOrder}
                  onChange={(e) => setNewCatOrder(Number(e.target.value))}
                  placeholder="Order"
                  className="w-24 px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
                />
                <button
                  type="submit"
                  className="flex-1 min-h-[38px] bg-zinc-900 text-white text-xs font-medium rounded-lg hover:bg-zinc-800 inline-flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Category
                </button>
              </div>
            </form>

            <form onSubmit={handleAddManualItem} className="bg-white border border-zinc-200 rounded-xl p-5 space-y-3">
              <h3 className="font-display text-sm font-semibold text-zinc-900">Add Dish Manually</h3>
              <select
                required
                value={itemForm.categoryId}
                onChange={(e) => setItemForm((p) => ({ ...p, categoryId: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
              >
                <option value="">Select category...</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                required
                value={itemForm.name}
                onChange={(e) => setItemForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="Dish Name"
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
              />
              <textarea
                rows={2}
                value={itemForm.description}
                onChange={(e) => setItemForm((p) => ({ ...p, description: e.target.value }))}
                placeholder="Short description..."
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="number"
                  step="0.01"
                  required
                  value={itemForm.price}
                  onChange={(e) => setItemForm((p) => ({ ...p, price: e.target.value }))}
                  placeholder="Price (₹)"
                  className="px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
                />
                <input
                  type="number"
                  step="0.5"
                  required
                  value={itemForm.taxRate}
                  onChange={(e) => setItemForm((p) => ({ ...p, taxRate: e.target.value }))}
                  placeholder="GST %"
                  className="px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
                />
              </div>
              <select
                value={itemForm.imageUrl}
                onChange={(e) => setItemForm((p) => ({ ...p, imageUrl: e.target.value }))}
                className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg"
              >
                {IMAGE_PRESETS.map((preset) => (
                  <option key={preset.label} value={preset.value}>
                    {preset.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={itemForm.variantsText}
                onChange={(e) => setItemForm((p) => ({ ...p, variantsText: e.target.value }))}
                placeholder="Variants: Half:160, Full:240"
                className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg"
              />
              <input
                type="text"
                value={itemForm.addonsText}
                onChange={(e) => setItemForm((p) => ({ ...p, addonsText: e.target.value }))}
                placeholder="Add-ons: Extra Butter:35, Cheese:50"
                className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg"
              />
              <button
                type="submit"
                className="w-full min-h-[40px] bg-emerald-800 text-white text-xs font-semibold rounded-lg hover:bg-emerald-900"
              >
                Save &amp; Publish Dish
              </button>
            </form>
          </div>

          {/* Live Items Table */}
          <div className="lg:col-span-8 bg-white border border-zinc-200 rounded-xl p-6">
            <h3 className="font-display text-base font-semibold text-zinc-900 mb-4">
              Published Menu Catalog ({items.length})
            </h3>
            {items.length === 0 ? (
              <p className="text-sm text-zinc-500 py-8 text-center">
                No menu items published yet. Import your menu PDF or add items on the left.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200 text-zinc-500">
                      <th className="py-2 pr-3">Dish</th>
                      <th className="py-2 pr-3">Category</th>
                      <th className="py-2 pr-3 text-right">Price</th>
                      <th className="py-2 pr-3 text-right">GST</th>
                      <th className="py-2 pr-3">Availability</th>
                      <th className="py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {items.map((item) => (
                      <tr key={item.id}>
                        <td className="py-3 pr-3">
                          <p className="font-medium text-zinc-900">{item.name}</p>
                          <p className="text-zinc-500">{item.source === 'OFFICIAL_PDF' ? 'Official PDF' : 'Manual'}</p>
                        </td>
                        <td className="py-3 pr-3 text-zinc-700">{item.categoryName}</td>
                        <td className="py-3 pr-3 text-right font-mono font-semibold text-zinc-900">
                          {formatInr(item.price)}
                        </td>
                        <td className="py-3 pr-3 text-right font-mono text-zinc-600">{item.taxRate}%</td>
                        <td className="py-3 pr-3">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                void updateDoc(doc(db, 'menuItems', item.id), {
                                  isSoldOut: !item.isSoldOut,
                                  updatedAt: serverTimestamp(),
                                })
                              }
                              className={`px-2 py-1 rounded text-[11px] font-medium ${
                                item.isSoldOut ? 'bg-red-100 text-red-800' : 'bg-emerald-50 text-emerald-800'
                              }`}
                            >
                              {item.isSoldOut ? 'Sold Out' : 'In Stock'}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void updateDoc(doc(db, 'menuItems', item.id), {
                                  isAvailable: !item.isAvailable,
                                  updatedAt: serverTimestamp(),
                                })
                              }
                              className="px-2 py-1 rounded border border-zinc-200 text-[11px] text-zinc-700"
                            >
                              {item.isAvailable ? 'Enabled' : 'Hidden'}
                            </button>
                          </div>
                        </td>
                        <td className="py-3 text-right">
                          <button
                            type="button"
                            onClick={() => void deleteDoc(doc(db, 'menuItems', item.id))}
                            className="p-1.5 text-zinc-400 hover:text-red-600"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'OFFERS' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-4 bg-white border border-zinc-200 rounded-xl p-5">
            <div className="flex items-center gap-2 mb-3">
              <Gift className="w-4 h-4 text-emerald-800" />
              <h3 className="font-display text-sm font-semibold text-zinc-900">
                Publish New Customer Offer
              </h3>
            </div>
            <p className="text-xs text-zinc-500 mb-4">
              Active offers appear immediately in customer login popups and the digital menu.
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!offerForm.name.trim()) return;
                const offerId = `OFFER-${Date.now().toString(36).toUpperCase()}`;
                await setDoc(doc(db, 'discounts', offerId), {
                  restaurantId,
                  branchId,
                  name: offerForm.name.trim(),
                  type: offerForm.type,
                  value: Number(offerForm.value || 0),
                  promoCode: offerForm.promoCode.trim().toUpperCase(),
                  minOrderAmount: Number(offerForm.minOrderAmount || 0),
                  description: offerForm.description.trim(),
                  status: 'ACTIVE',
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                  createdBy: user.uid,
                });
                await logAuditEvent({
                  restaurantId,
                  branchId,
                  environment,
                  actorUid: user.uid,
                  actorEmail: user.email || '',
                  actorRole: userRole,
                  action: 'PUBLISH_OFFER',
                  entityType: 'discount',
                  entityId: offerId,
                  summary: `Published live offer "${offerForm.name.trim()}" (${offerForm.type} ${offerForm.value}).`,
                });
                setOfferForm({
                  name: '',
                  type: 'PERCENTAGE',
                  value: '10',
                  promoCode: '',
                  minOrderAmount: '0',
                  description: '',
                });
                setStatusMsg({
                  type: 'success',
                  text: 'Offer published! Logged-in customers will see an automatic offer popup.',
                });
              }}
              className="space-y-3"
            >
              <input
                type="text"
                required
                value={offerForm.name}
                onChange={(e) => setOfferForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="Offer Title (e.g. Weekend Family Feast)"
                className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={offerForm.type}
                  onChange={(e) =>
                    setOfferForm((p) => ({ ...p, type: e.target.value as 'PERCENTAGE' | 'FLAT' }))
                  }
                  className="px-3 py-2 text-xs border border-zinc-200 rounded-lg"
                >
                  <option value="PERCENTAGE">Percentage (%)</option>
                  <option value="FLAT">Flat INR (₹)</option>
                </select>
                <input
                  type="number"
                  required
                  min="1"
                  step="0.5"
                  value={offerForm.value}
                  onChange={(e) => setOfferForm((p) => ({ ...p, value: e.target.value }))}
                  placeholder="Value"
                  className="px-3 py-2 text-xs border border-zinc-200 rounded-lg font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={offerForm.promoCode}
                  onChange={(e) => setOfferForm((p) => ({ ...p, promoCode: e.target.value }))}
                  placeholder="Promo Code (e.g. WELCOME10)"
                  className="px-3 py-2 text-xs border border-zinc-200 rounded-lg font-mono uppercase"
                />
                <input
                  type="number"
                  min="0"
                  value={offerForm.minOrderAmount}
                  onChange={(e) => setOfferForm((p) => ({ ...p, minOrderAmount: e.target.value }))}
                  placeholder="Min Bill ₹"
                  className="px-3 py-2 text-xs border border-zinc-200 rounded-lg font-mono"
                />
              </div>
              <textarea
                rows={2}
                value={offerForm.description}
                onChange={(e) => setOfferForm((p) => ({ ...p, description: e.target.value }))}
                placeholder="Offer terms / description for guests..."
                className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg"
              />
              <button
                type="submit"
                className="w-full min-h-[40px] bg-emerald-800 text-white text-xs font-semibold rounded-lg hover:bg-emerald-900"
              >
                Publish Offer Now
              </button>
            </form>
          </div>

          <div className="lg:col-span-8 bg-white border border-zinc-200 rounded-xl p-6">
            <h3 className="font-display text-base font-semibold text-zinc-900 mb-4">
              Restaurant Offers &amp; Discounts ({offers.length})
            </h3>
            {offers.length === 0 ? (
              <p className="text-sm text-zinc-500 py-8 text-center">
                No promotional offers created yet. Publish an offer on the left to notify customers live.
              </p>
            ) : (
              <div className="divide-y divide-zinc-100">
                {offers.map((offer) => (
                  <div key={offer.id} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-zinc-900">
                        {offer.name}{' '}
                        <span className="font-mono text-emerald-800">
                          ({offer.type === 'PERCENTAGE' ? `${offer.value}% OFF` : `${formatInr(offer.value)} OFF`})
                        </span>
                      </div>
                      {offer.description && <p className="text-xs text-zinc-600 mt-0.5">{offer.description}</p>}
                      <p className="text-[11px] text-zinc-500 mt-0.5 font-mono">
                        {offer.promoCode ? `Code: ${offer.promoCode} · ` : ''}
                        {Number(offer.minOrderAmount || 0) > 0
                          ? `Min Order: ${formatInr(offer.minOrderAmount)}`
                          : 'No minimum order'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void updateDoc(doc(db, 'discounts', offer.id), {
                            status: offer.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                            updatedAt: serverTimestamp(),
                          })
                        }
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                          offer.status === 'ACTIVE'
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : 'bg-zinc-100 text-zinc-600 border border-zinc-200'
                        }`}
                      >
                        {offer.status === 'ACTIVE' ? 'Active' : 'Paused'}
                      </button>
                      {userRole === 'OWNER' && (
                        <button
                          type="button"
                          onClick={() => void deleteDoc(doc(db, 'discounts', offer.id))}
                          className="p-1.5 text-zinc-400 hover:text-red-600"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
