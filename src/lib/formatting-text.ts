
const EMAIL_FOOTER_TEXT = [
  "Regards,",
  "Sales & Support Team",
  "Electrochem Power Systems Private Limited (ELECTROCHEM – INFINITE POWER)",
  "Noida, Uttar Pradesh | https://www.electrochem-store.com/",
].join("\n");

export function composePlainEmail(body: string): string {
  const cleanBody = body
    .trim()
    .replace(/^(dear\s+[^,\n]+,|hello[^,\n]*,|hi[^,\n]*,)\s*/i, "")
    .replace(/\n*\s*(best\s+|warm\s+)?regards,[\s\S]*$/i, "")
    .trim();

  return `Dear Sir/Madam,\n\n${cleanBody}\n\n${EMAIL_FOOTER_TEXT}`;
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatInlineHtml(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(
      /(https?:\/\/[^\s<]+)/g,
      '<a href="$1" style="color:#0b57d0;text-decoration:none;">$1</a>',
    );
}

export function buildHtmlEmail(plainText: string): string {
  const blocks = plainText.trim().split(/\n{2,}/);
  const lastIdx = blocks.length - 1;

  const htmlBlocks = blocks.map((block, idx) => {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

    // Style the final signature block subtly
    if (idx === lastIdx && /^regards,/i.test(lines[0] || "")) {
      const sigLines = lines.map((l, i) => {
        const safe = formatInlineHtml(l);
        if (i === 1) return `<strong>${safe}</strong>`;
        if (i === 3) return `<span style="color:#555555;">${safe}</span>`;
        return safe;
      });
      return `<div style="margin-top:20px;padding-top:12px;border-top:1px solid #e5e7eb;font-size:13px;line-height:1.6;color:#333333;">${sigLines.join("<br/>")}</div>`;
    }

    // Render bullet blocks as proper HTML lists
    const isBulletList = lines.every((l) => /^[-•*]\s+/.test(l));
    if (isBulletList) {
      const items = lines
        .map((l) => l.replace(/^[-•*]\s+/, ""))
        .map((l) => `<li style="margin:0 0 6px 0;">${formatInlineHtml(l)}</li>`)
        .join("");
      return `<ul style="margin:0 0 14px 0;padding-left:20px;">${items}</ul>`;
    }

    // Standard paragraph
    const para = lines.map((l) => formatInlineHtml(l)).join("<br/>");
    return `<p style="margin:0 0 14px 0;">${para}</p>`;
  });

  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937;max-width:640px;">${htmlBlocks.join("")}</div>`;
}