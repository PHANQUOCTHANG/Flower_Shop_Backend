/**
 * Lọc lại mô tả HTML của toàn bộ sản phẩm đang có trong DB (chống XSS lưu trữ).
 *
 * Chạy thử (không ghi):  npx ts-node -r tsconfig-paths/register scripts/sanitize-product-descriptions.ts --dry-run
 * Chạy thật:             npx ts-node -r tsconfig-paths/register scripts/sanitize-product-descriptions.ts
 */
import "dotenv/config";
import prisma from "../src/lib/prisma";
import { sanitizeProductHtml, stripHtml } from "../src/utils/sanitizeHtml";

const dryRun = process.argv.includes("--dry-run");

async function main() {
  const products = await prisma.product.findMany({
    select: { id: true, name: true, description: true, shortDescription: true },
  });

  let changed = 0;
  for (const p of products) {
    const description = sanitizeProductHtml(p.description);
    const shortDescription = stripHtml(p.shortDescription);
    const differs =
      (description ?? null) !== (p.description ?? null) ||
      (shortDescription ?? null) !== (p.shortDescription ?? null);
    if (!differs) continue;

    changed++;
    console.log(`${dryRun ? "[DRY]" : "[FIX]"} ${p.name} (${p.id})`);
    if (!dryRun) {
      await prisma.product.update({
        where: { id: p.id },
        data: { description, shortDescription },
      });
    }
  }

  console.log(`Xong: ${changed}/${products.length} sản phẩm ${dryRun ? "cần" : "đã"} được lọc.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
