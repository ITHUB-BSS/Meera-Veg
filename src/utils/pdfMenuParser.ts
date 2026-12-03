import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createWorker } from 'tesseract.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface ParsedPdfMenuItem {
  categoryName: string;
  name: string;
  description: string;
  price: number;
  variants: Array<{ name: string; price: number }>;
  addons: Array<{ name: string; price: number }>;
  needsReview: boolean;
}

export interface ParsedPdfMenuResult {
  pageCount: number;
  totalTextItems: number;
  usedOcr: boolean;
  items: ParsedPdfMenuItem[];
}

interface PositionedText {
  str: string;
  x: number;
  y: number;
  width: number;
}

function cleanText(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

function base64ToUint8Array(base64OrDataUrl: string): Uint8Array {
  const cleaned = base64OrDataUrl.replace(/^data:[^;]*;base64,/i, '').trim();
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isIgnoredHeaderOrFooter(line: string): boolean {
  if (!line || line.length < 2) return true;
  if (/^(page\s*\d+|\d+\s*\/\s*\d+)$/i.test(line)) return true;
  if (/^(gstin|fssai|ph:|phone:|mob:|mobile:|tel:|www\.|http|email:|e-mail:)/i.test(line)) return true;
  if (/^[-–—_=*•.|~\s]+$/.test(line)) return true;
  if (/^\+?\d[\d\s-]{8,}$/.test(line)) return true;
  return false;
}

function looksLikeCategoryHeading(line: string): boolean {
  if (line.length < 2 || line.length > 52) return false;
  if (/\d/.test(line)) return false;
  if (/[.,:;!?]$/.test(line) && line.length > 28) return false;
  const words = line.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 6) return false;
  const upperCount = (line.match(/[A-Z]/g) || []).length;
  const letterCount = (line.match(/[A-Za-z]/g) || []).length;
  if (letterCount < 2) return false;
  const isMostlyUpper = upperCount / letterCount >= 0.7;
  const isTitleCaseShort =
    words.length <= 4 && words.every((w) => /^[A-Z&/()]/.test(w) || /^(and|of|in|with|&)$/i.test(w));
  return isMostlyUpper || isTitleCaseShort;
}

function toTitleCase(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(And|Of|In|With|Or)\b/g, (m) => m.toLowerCase())
    .replace(/^./, (m) => m.toUpperCase());
}

function parseMenuRowSegment(segment: string, currentCategory: string): ParsedPdfMenuItem | null {
  const line = cleanText(segment);
  if (!line || isIgnoredHeaderOrFooter(line)) return null;

  // Match dual/multi prices at end: e.g. "Paneer Chilli Half 160 / Full 260" or "Dal Fry 140 / 210"
  const dualPriceMatch = line.match(
    /^(.*?)\s+(?:([A-Za-z]{2,12})\s*[:\-]?\s*)?(?:₹|rs\.?|inr)?\s*(\d{2,5}(?:\.\d{1,2})?)\s*(?:\/[-.]?)?\s*[\/|]\s*(?:([A-Za-z]{2,12})\s*[:\-]?\s*)?(?:₹|rs\.?|inr)?\s*(\d{2,5}(?:\.\d{1,2})?)\s*(?:\/[-.]?)?$/i
  );
  if (dualPriceMatch) {
    const rawName = cleanText(dualPriceMatch[1]).replace(/[-–—.:•_=~]+$/, '').trim();
    const label1 = cleanText(dualPriceMatch[2] || 'Half');
    const price1 = Number(dualPriceMatch[3]);
    const label2 = cleanText(dualPriceMatch[4] || 'Full');
    const price2 = Number(dualPriceMatch[5]);
    if (rawName.length >= 2 && /[A-Za-z]/.test(rawName) && price1 > 0 && price1 < 25000 && price2 > 0 && price2 < 25000) {
      return {
        categoryName: currentCategory,
        name: rawName,
        description: '',
        price: price1,
        variants: [
          { name: label1, price: price1 },
          { name: label2, price: price2 },
        ],
        addons: [],
        needsReview: false,
      };
    }
  }

  // Match single trailing price: e.g. "Paneer Tikka Masala .... ₹280/-" or "Masala Dosa 110"
  const singlePriceMatch = line.match(
    /^(.*?)\s*(?:[-–—.:•_=~]{2,}|\s)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5}(?:\.\d{1,2})?)\s*(?:\/[-.]?)?$/i
  );
  if (singlePriceMatch) {
    const rawName = cleanText(singlePriceMatch[1]).replace(/[-–—.:•_=~]+$/, '').trim();
    const price = Number(singlePriceMatch[2]);
    if (
      rawName.length >= 2 &&
      /[A-Za-z]/.test(rawName) &&
      !/^(total|subtotal|gst|cgst|sgst|tax|discount|service charge|qty|rate|price|sr\.?\s*no)/i.test(rawName) &&
      price >= 5 &&
      price <= 25000
    ) {
      return {
        categoryName: currentCategory,
        name: rawName,
        description: '',
        price,
        variants: [],
        addons: [],
        needsReview: false,
      };
    }
  }

  return null;
}

function splitRowIntoColumns(rowItems: PositionedText[]): string[] {
  if (rowItems.length === 0) return [];
  const sorted = [...rowItems].sort((a, b) => a.x - b.x);
  const segments: string[] = [];
  let currentParts: string[] = [sorted[0].str];
  let prevEnd = sorted[0].x + Math.max(sorted[0].width, 4);

  for (let i = 1; i < sorted.length; i += 1) {
    const item = sorted[i];
    const gap = item.x - prevEnd;
    const soFar = cleanText(currentParts.join(' '));
    // Split multi-column menu rows if there's a wide horizontal gap after a price
    if (gap > 36 && /\d{2,5}\s*(?:\/-)?$/.test(soFar)) {
      segments.push(soFar);
      currentParts = [item.str];
    } else {
      currentParts.push(item.str);
    }
    prevEnd = Math.max(prevEnd, item.x + Math.max(item.width, 4));
  }

  const last = cleanText(currentParts.join(' '));
  if (last) segments.push(last);
  return segments;
}

function parseLinesIntoMenu(lines: string[], startCategory = 'Menu'): { items: ParsedPdfMenuItem[]; lastCategory: string } {
  let currentCategory = startCategory;
  const items: ParsedPdfMenuItem[] = [];
  const seenKeys = new Set<string>();

  for (const rawLine of lines) {
    const cleaned = cleanText(rawLine);
    if (!cleaned || isIgnoredHeaderOrFooter(cleaned)) continue;

    const parsedItem = parseMenuRowSegment(cleaned, currentCategory);
    if (parsedItem) {
      const dedupeKey = `${parsedItem.categoryName.toLowerCase()}::${parsedItem.name.toLowerCase()}::${parsedItem.price}`;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        items.push(parsedItem);
      }
      continue;
    }

    if (looksLikeCategoryHeading(cleaned)) {
      currentCategory = toTitleCase(cleaned);
    }
  }

  return { items, lastCategory: currentCategory };
}

function extractLinesFromOcrPage(data: {
  text?: string;
  blocks?: Array<{
    paragraphs?: Array<{
      lines?: Array<{
        text: string;
        words?: Array<{ text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }>;
      }>;
    }>;
  }> | null;
}): string[] {
  const outputLines: string[] = [];
  if (Array.isArray(data.blocks) && data.blocks.length > 0) {
    for (const block of data.blocks) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          if (Array.isArray(line.words) && line.words.length > 0) {
            const wordPositions: PositionedText[] = line.words.map((w) => ({
              str: w.text,
              x: w.bbox.x0,
              y: w.bbox.y0,
              width: Math.max(4, w.bbox.x1 - w.bbox.x0),
            }));
            outputLines.push(...splitRowIntoColumns(wordPositions));
          } else if (line.text) {
            outputLines.push(line.text);
          }
        }
      }
    }
  }
  if (outputLines.length === 0 && data.text) {
    outputLines.push(...data.text.split(/\r?\n/));
  }
  return outputLines;
}

export async function extractMenuFromPdfBase64(
  pdfBase64: string,
  onProgress?: (message: string) => void
): Promise<ParsedPdfMenuResult> {
  const bytes = base64ToUint8Array(pdfBase64);
  const loadingTask = pdfjsLib.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;

  let totalTextItems = 0;
  const textLines: string[] = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();
    const rows: Array<{ y: number; items: PositionedText[] }> = [];

    for (const rawItem of content.items) {
      if (!('str' in rawItem)) continue;
      const str = String(rawItem.str || '');
      if (!str.trim()) continue;
      totalTextItems += 1;

      const transform = Array.isArray(rawItem.transform) ? rawItem.transform : [1, 0, 0, 1, 0, 0];
      const x = Number(transform[4] || 0);
      const y = Number(transform[5] || 0);
      const width = Number(rawItem.width || 0);

      const existingRow = rows.find((r) => Math.abs(r.y - y) <= 4.5);
      if (existingRow) {
        existingRow.items.push({ str, x, y, width });
      } else {
        rows.push({ y, items: [{ str, x, y, width }] });
      }
    }

    rows.sort((a, b) => b.y - a.y);
    for (const row of rows) {
      textLines.push(...splitRowIntoColumns(row.items));
    }
  }

  if (totalTextItems > 0) {
    const parsed = parseLinesIntoMenu(textLines);
    return {
      pageCount: pdf.numPages,
      totalTextItems,
      usedOcr: false,
      items: parsed.items,
    };
  }

  // Scanned image-only PDF: render each page to canvas and run browser OCR via Tesseract.js
  const maxOcrPages = Math.min(pdf.numPages, 15);
  const ocrLines: string[] = [];
  onProgress?.(`Scanned PDF detected (${pdf.numPages} page${pdf.numPages > 1 ? 's' : ''}). Loading browser OCR engine...`);

  const worker = await createWorker('eng');
  try {
    for (let pageNum = 1; pageNum <= maxOcrPages; pageNum += 1) {
      onProgress?.(`Scanning page ${pageNum} of ${maxOcrPages} with browser OCR...`);
      const page = await pdf.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(2.2, Math.max(1.4, 1600 / Math.max(baseViewport.width, 600)));
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvas,
        canvasContext: ctx,
        viewport,
      }).promise;

      const result = await worker.recognize(canvas, {}, { blocks: true, text: true });
      ocrLines.push(...extractLinesFromOcrPage(result.data));
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    await worker.terminate();
  }

  const parsedOcr = parseLinesIntoMenu(ocrLines);
  return {
    pageCount: pdf.numPages,
    totalTextItems: ocrLines.length,
    usedOcr: true,
    items: parsedOcr.items,
  };
}
