# Legal pages and buyer export — deployment review, 02.12.2026

## Published documents
The user provided two original PDFs dated 2 December 2026:
- `oferta_artems_carbon.pdf` — 7 pages, displayed in full (page by page) as `/offer.html`.
- `privacy_artems_carbon.pdf` — 6 pages, displayed in full (page by page) as `/privacy.html`.

The source documents are transcribed to accessible HTML; **the legal wording was not rewritten**. `/legal.html` redirects to `/offer.html`. The main site footer, video checkout, and product checkout link directly to the new pages.

## Mandatory legal/accounting review before public sales
This implementation publishes the customer-supplied wording unchanged. The following inconsistencies must be resolved by the operator, not guessed or silently edited in code:

1. **INN mismatch.** The provided offer and privacy identify the individual entrepreneur by INN **482615458986**. The previously received CloudKassir test receipt screenshot displayed a different merchant INN (**7727563778**). Verify legal ownership of the contract, T-Bank terminal and KKT with the operator. **Do not enable public sales until these are reconciled.**
2. **Hosting provider.** The privacy document says Selectel Moscow and explicitly disclaims GitHub Pages. Confirm that the production database and API are actually on the claimed provider/geo; the historical VDS deployment configuration was discussed with FirstByte. Changes to operator facts require an updated policy from the owner.
3. **Lesson fulfillment.** The offer and privacy promise access to a **Telegram channel** emailed after payment. Current production code implements **private HTTPS lesson playback** and requires a real private MP4 and delivery secret. Align delivery mechanism and term with the signed offer before accepting real lesson payments.
4. **End date.** Source documents say paid video access ends **31.12.2026**. Before that deadline and any extension of public sales, update the accepted offer and customer-facing materials.
5. **Promotion/drawing.** The public site describes transfer of a vehicle upon sale of 9,500 lessons, while the provided offer focuses on goods and licensed video access. The operator and counsel must check any separate mandatory contest/drawing rules and advertising restrictions.

No payment switch is changed by this PR; `PAYMENTS_ENABLED=false`.

## Buyer list/export
`/admin/` → Analytics → Buyers: only customers with **currently paid** orders, aggregated per email. Shows existing contact snapshot where available (name, phone, Instagram), paid order count, revenue, video quantity and product summary. Pending/cancelled/refunded orders are excluded from current buyer spend; all orders remain in the existing orders ledger.

A session-protected `GET /api/admin/buyers/export.xlsx` returns a real XLSX workbook with sheets **Покупатели**, **Заказы** and **Номера уроков**. User-supplied strings are written as Excel inline-string values, not formulas. No CVV, PAN, bank auth credentials, or payment webhook payloads are exported. The downloaded file contains sensitive personal data and should only be stored on encrypted administrator devices. The endpoint has no-store cache headers and is never public. A 10,000-buyer limit fails closed to avoid partial exports.

## Testing
CI includes full HTML page content, links in both checkouts and footer, SVG favicon, admin-only endpoint contract, mocked-bank integration for paid buyers and XLSX export, and XLSX formula injection prevention. Production database rows are never modified by these tests.
