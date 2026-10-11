import sanitizeHtml from "sanitize-html";

// Danh sách thẻ/thuộc tính cho phép trong mô tả sản phẩm (nội dung do admin soạn
// bằng trình soạn thảo). Mọi thẻ script/style/iframe và thuộc tính on* bị loại bỏ.
const PRODUCT_HTML_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    "p", "br", "strong", "b", "em", "i", "u", "s",
    "ul", "ol", "li", "h2", "h3", "h4", "blockquote", "a", "img", "span",
  ],
  allowedAttributes: {
    a: ["href", "title", "target", "rel"],
    img: ["src", "alt", "title", "width", "height"],
    span: ["style"],
    p: ["style"],
  },
  allowedStyles: {
    "*": {
      "text-align": [/^(left|right|center|justify)$/],
      "font-weight": [/^(bold|normal|[1-9]00)$/],
    },
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: { img: ["https"] },
  transformTags: {
    a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer", target: "_blank" }),
  },
  disallowedTagsMode: "discard",
};

export const MAX_DESCRIPTION_LENGTH = 20_000;

export const sanitizeProductHtml = (html: string | null | undefined): string | null => {
  if (html == null) return null;
  const cleaned = sanitizeHtml(String(html), PRODUCT_HTML_OPTIONS).trim();
  return cleaned.length ? cleaned.slice(0, MAX_DESCRIPTION_LENGTH) : null;
};

// Văn bản thuần: bỏ hết thẻ HTML
export const stripHtml = (text: string | null | undefined): string | null => {
  if (text == null) return null;
  return sanitizeHtml(String(text), { allowedTags: [], allowedAttributes: {} }).trim() || null;
};
