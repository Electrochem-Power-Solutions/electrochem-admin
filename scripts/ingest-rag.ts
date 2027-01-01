import { Index } from '@upstash/vector';
import fs from 'fs';
import path from 'path';

const index = new Index({
  url: 'url',
  token: 'token'
});

interface Chunk {
  section: string;
  text: string;
}

function splitLargeTableSection(
  parentHeading: string,
  subHeading: string,
  body: string,
  maxRowsPerChunk = 12
): Chunk[] {
  const lines = body.split('\n');
  const tableStartIdx = lines.findIndex((l) => l.trim().startsWith('|'));

  // Not a table or small enough to keep as a single chunk
  if (tableStartIdx === -1) {
    return [
      {
        section: `${parentHeading} > ${subHeading}`,
        text: `${parentHeading}\n${subHeading}\n\n${body}`.trim(),
      },
    ];
  }

  const intro = lines.slice(0, tableStartIdx).join('\n').trim();
  const tableHeader = lines.slice(tableStartIdx, tableStartIdx + 2).join('\n');
  const tableRows = lines
    .slice(tableStartIdx + 2)
    .filter((l) => l.trim().startsWith('|'));

  if (tableRows.length <= maxRowsPerChunk) {
    return [
      {
        section: `${parentHeading} > ${subHeading}`,
        text: `${parentHeading}\n${subHeading}\n\n${body}`.trim(),
      },
    ];
  }

  const chunks: Chunk[] = [];
  for (let i = 0; i < tableRows.length; i += maxRowsPerChunk) {
    const slice = tableRows.slice(i, i + maxRowsPerChunk);
    const partNo = Math.floor(i / maxRowsPerChunk) + 1;
    const totalParts = Math.ceil(tableRows.length / maxRowsPerChunk);
    const sectionLabel = `${parentHeading} > ${subHeading} (Part ${partNo}/${totalParts})`;

    const content = [
      parentHeading,
      `${subHeading} (Part ${partNo}/${totalParts})`,
      intro,
      tableHeader,
      ...slice,
    ]
      .filter(Boolean)
      .join('\n');

    chunks.push({ section: sectionLabel, text: content.trim() });
  }

  return chunks;
}

function chunkMarkdown(rawMd: string): Chunk[] {
  const chunks: Chunk[] = [];
  // Split into major ## sections first
  const majorSections = rawMd.split(/\n(?=## )/);

  for (const major of majorSections) {
    const trimmedMajor = major.trim();
    if (!trimmedMajor || trimmedMajor.startsWith('## Table of Contents')) {
      continue;
    }

    const majorLines = trimmedMajor.split('\n');
    const parentHeading = majorLines[0].replace(/^#+\s*/, '').trim();
    const restOfMajor = majorLines.slice(1).join('\n').trim();

    if (!restOfMajor) continue;

    // Check if this major section has ### subsections
    const subParts = restOfMajor.split(/\n(?=### )/);

    for (const part of subParts) {
      const trimmedPart = part.trim();
      if (!trimmedPart) continue;

      if (trimmedPart.startsWith('### ')) {
        const subLines = trimmedPart.split('\n');
        const subHeading = subLines[0].replace(/^#+\s*/, '').trim();
        const subBody = subLines.slice(1).join('\n').trim();

        if (subBody.length < 20) continue;

        chunks.push(
          ...splitLargeTableSection(parentHeading, subHeading, subBody, 12)
        );
      } else if (trimmedPart.length > 40) {
        // Intro text directly under ## (e.g., top document notice or standalone section)
        chunks.push({
          section: parentHeading,
          text: `${parentHeading}\n\n${trimmedPart}`,
        });
      }
    }
  }

  return chunks;
}

async function main() {
  const mdPath = path.join(
    process.cwd(),
    'src/data/electrochem_complete_knowledge_base.md'
  );
  const rawMd = fs.readFileSync(mdPath, 'utf-8');

  const chunks = chunkMarkdown(rawMd);
  console.log(`Prepared ${chunks.length} clean chunks.`);

  await index.reset();

  const vectors = chunks.map((chunk, idx) => ({
    id: `electrochem-${idx + 1}`,
    data: chunk.text,
    metadata: {
      section: chunk.section,
      text: chunk.text,
    },
  }));

  // Upsert in batches of 50
  const BATCH_SIZE = 50;
  for (let i = 0; i < vectors.length; i += BATCH_SIZE) {
    const batch = vectors.slice(i, i + BATCH_SIZE);
    await index.upsert(batch);
  }

  console.log(`Successfully indexed ${vectors.length} chunks into Upstash Vector.`);
}

main().catch(console.error);