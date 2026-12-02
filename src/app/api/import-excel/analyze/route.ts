import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
// import * as XLSX from 'xlsx'; // Removing
import { parseExcelBuffer } from '@/lib/excel';
import getOpenAI, { AIProvider, resolveDefaultModel } from '@/lib/ai/client';
import { getConfig } from '@/lib/config';

const AI_ANALYSIS_PROMPT = `You are an intelligent data analyst. Analyze Excel column headers and suggest mappings to a production tracking system.

The system uses these field types:
1. **WO ID** (required): Work Order ID (e.g., "WO-123", "123456", "Order Number")
2. **Detail Columns**: Descriptive fields like "Customer", "Quantity", "Product Name", "ECD Date"
3. **Step Columns**: Production process steps (e.g., "Cutting", "Assembly", "QC", "Shipping")

Given the headers, return a JSON object:
{
  "woIdColumn": "exact header name for WO ID",
  "detailColumns": ["header1", "header2"],
  "stepColumns": ["step1", "step2", "step3"],
  "confidence": 0.0-1.0,
  "notes": "any observations"
}

Be smart. Common patterns:
- WO ID often contains: "WO", "Order", "Job", "Work Order", "ID"
- Date-like columns or short status names are usually steps
- Longer descriptive headers are usually details`;

export async function POST(request: NextRequest) {
    const session = await getSession();
    if (!session || (session.role !== 'admin' && session.role !== 'supervisor')) {
        return NextResponse.json({ error: 'Access denied' }, { status: 403 });
    }

    try {
        const formData = await request.formData();
        const file = formData.get('file') as File;
        const productId = formData.get('productId') as string;

        if (!file) {
            return NextResponse.json({ error: 'File is required' }, { status: 400 });
        }

        // Read Excel
        const arrayBuffer = await file.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        let sheetName = '';
        let rawData: unknown[][] = [];
        try {
            const parsed = await parseExcelBuffer(buffer);
            sheetName = parsed.sheetName;
            rawData = parsed.rawData;
        } catch (e) {
            return NextResponse.json({ error: `Failed to parse Excel: ${e instanceof Error ? e.message : String(e)}` }, { status: 400 });
        }

        if (rawData.length < 2) {
            return NextResponse.json({ error: 'Excel must have at least 2 rows' }, { status: 400 });
        }

        // Extract headers (assume row 2 is headers)
        const headers = (rawData[1] as (string | null)[])
            .map((h: string | null) => h ? String(h).trim() : '')
            .filter((h: string) => h && h.length > 0 && !h.includes('null'));

        // Get existing product config (if any) for context & AI model override
        let existingSteps: string[] = [];
        let productConfig: Record<string, any> = {};
        if (productId) {
            const product = await prisma.product.findUnique({ where: { id: productId } });
            if (product) {
                productConfig = JSON.parse(product.config || '{}');
                existingSteps = productConfig.steps || [];
            }
        }

        // Call AI to analyze
        const config = getConfig();
        const provider: AIProvider = productConfig.aiProvider || config.aiProvider || 'openai';
        const aiClient = getOpenAI(provider);

        const contextMessage = existingSteps.length > 0
            ? `\n\nExisting product steps for reference: ${existingSteps.join(', ')}`
            : '';

        const model = productConfig.aiModel || resolveDefaultModel(provider, config);

        const response = await aiClient.chat.completions.create({
            model: model,
            messages: [
                { role: 'system', content: AI_ANALYSIS_PROMPT },
                {
                    role: 'user',
                    content: `Analyze these Excel headers:\n${JSON.stringify(headers, null, 2)}${contextMessage}\n\nReturn JSON mapping.`
                }
            ],
            ...(model === 'deepseek-reasoner' ? {} : { response_format: { type: 'json_object' as const } })
        });

        const aiResult = response.choices[0]?.message?.content;
        let mapping = { woIdColumn: null, detailColumns: [], stepColumns: [], confidence: 0, notes: '' };

        try {
            mapping = JSON.parse(aiResult || '{}');
        } catch {
            mapping.notes = 'AI response parsing failed. Manual mapping required.';
        }

        // Preview: Get first 5 data rows
        const previewRows = rawData.slice(2, 7).map((row: any) => {
            const rowObj: Record<string, string> = {};
            headers.forEach((h: string, i: number) => {
                rowObj[h] = row[i] ? String(row[i]) : '';
            });
            return rowObj;
        });

        return NextResponse.json({
            success: true,
            sheetName,
            headers,
            aiMapping: mapping,
            preview: previewRows,
            totalRows: rawData.length - 2
        });
    } catch (error) {
        console.error('AI Analysis Error:', error);
        return NextResponse.json({
            error: error instanceof Error ? error.message : 'Analysis failed'
        }, { status: 500 });
    }
}
