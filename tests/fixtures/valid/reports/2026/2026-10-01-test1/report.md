---
listing: amazon-uk/B0TEST0001
purchased: 2026-09-20
price_gbp: 19.99
markings: [CE]
submitted: 2026-10-01
submitted_by: anonymous
verification: reviewed
video: { url: 'https://youtu.be/Ab3_dE-fGh1?si=tracking', caption: The continuity test on the earth pin. }
photos:
  - { file: 01-as-delivered.jpg, caption: The lamp as delivered., kind: product }
  - { file: 02-rating-label.jpg, caption: 'Rating label: 220-240V, 40W max, CE mark, no Class II symbol.', kind: label }
  - { file: 03-plug-opened.jpg, caption: The plug opened. Nothing is connected to the earth terminal., kind: plug }
  - { file: 04-continuity.jpg, caption: 'Meter on continuity, one probe on the earth pin, one on the metal base: OL (open circuit). Lamp unplugged.', kind: test }
  - { file: 05-reply.jpg, caption: Amazon's reply in the customer service chat (personal details hidden)., kind: correspondence }
findings:
  - hazard: no-earth-connection
    description: The plug's earth terminal has no wire attached, and the meter shows open circuit between the earth pin and the metal base, arm and shade.
    photos: [03-plug-opened.jpg, 04-continuity.jpg]
  - hazard: fuse-missing-or-wrong
    description: The plug is fitted with a 13 A fuse on a thin two-core lamp flex.
    photos: [03-plug-opened.jpg]
  - hazard: suspect-conformity-marking
    description: The rating label carries a CE mark.
    photos: [02-rating-label.jpg]
actions:
  - date: 2026-09-25
    to: marketplace
    organisation: Amazon UK customer service
    channel: chat
    outcome: declined
    quote: As this item is sold by a third-party seller, we are unable to take action on the listing. Please contact the seller directly.
    screenshot: 05-reply.jpg
  - date: 2026-09-28
    to: trading-standards
    organisation: Citizens Advice consumer helpline
    reference: TEST-12345
    outcome: pending
---

I bought this lamp for a home office. When I changed the plug's fuse I noticed the earth terminal
was empty and the flex has only two wires. The lamp's base, arm and shade are bare metal.

I tested it unplugged with a multimeter and recorded the results in the photos.
