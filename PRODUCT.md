# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The studio administrator manages packages, frames, rooms, staff, settings, print jobs and image storage. Receptionists issue shooting codes, monitor rooms and printing, and open kiosks for active rooms. Customers scan the album QR code on their phones to view and download their photographs, framed photo and time-lapse video. In a PTB room, choosing photographs, framing and printing happen at the kiosk and print on the room's DNP RX1. In a Selfbooth room, the customer chooses photographs, a frame set and the layout on the phone (Ảnh → Chọn khung → Ghép ảnh → Bản in) and sends the 20 × 30 sheet to the counter's print queue; staff print it on the DS820. Guests can also send phone photos to the studio TV through the projector page (`/gui-anh`).

## Product Purpose

Connect the reception desk, room kiosk and customer's personal album in one photobooth workflow. Keep frequent actions easy to find and usable on phones as well as the studio computer.

## Operating Context

Vietnamese interface. Desktop reception and camera kiosks; customers scan an album QR code on mobile. Camera images arrive through a selected local folder. PTB rooms print 10 × 15 cm sheets (or two 5 × 15 cm strips) on a DNP RX1 through the local print program; Selfbooth rooms print 20 × 30 cm sheets on a DS820 at the counter.

## Capabilities and Constraints

- Existing React/Vite frontend and separate Node/MongoDB backend; visual redesign keeps API contracts and role permissions.
- Receptionists access overview, shooting codes, print queue and active rooms/kiosk setup. Administrative CRUD and financial information remain restricted.
- Individual images expire `MEDIA_TTL_HOURS` after capture (24 hours; set on Render); actual expiration and storage measurements drive warnings.
- The album link is the customer's key: album responses carry only photos, ticket code and print details, never the booker's name, phone or payment data.
- Kiosk photo filters and composition, album downloads, print submission and truthful print confirmation must continue working.
- Preserve the custom storage-assistant name and user-requested messages.

## Brand Commitments

Keep the supplied logo at `public/logo-m.jpg`: a brown script “M.” on cream (replaced the pink-on-chocolate monogram on 2026-10-22), cropped square around the letter so it reads at small sizes. Primary color must be brown; the user delegates the particular brown and requests a complete professional, readable redesign using Impeccable.

## Evidence on Hand

Existing application code, actual logo, user screenshots and repeatable browser fixtures. Fixtures contain synthetic customers and images; never treat their numbers as production claims.

## Product Principles

- Make the next meaningful action clear.
- Show photographs prominently while keeping controls readable.
- Keep role boundaries and live operational states honest.
- Use one consistent control language across desktop, phone and kiosk.
