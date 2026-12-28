# Overnight, design

**A product, not a poster.** A cool white ground, hairline borders, one blue for the mark and the step in progress, and a dark primary button. Every figure is read from the offer or the chain and sits in a ticket or a table the way it does in a trading product.

- Type: Inter Tight Variable for the interface and the titles, IBM Plex Mono for hashes and contract ids. Page title 34/44px semibold, section title 28/34px, body 16 to 17px, secondary text in muted foreground. Figures are tabular.
- Colour: background #fafbfe, card #ffffff, muted #f3f5fa, border #e3e7ef, primary #171c28, brand #2453d6 with brand-soft #e8eefd, good #1b7a4b, warn #8f5a00, bad #b42318, each with a soft form. Nothing outside these tokens.
- Shape: 12px base radius. 20px tickets with a hairline border and a soft shadow, 16px tables, 12px controls, 44px inputs, buttons of 40px and 48px.
- Space: one wrap of 1200px with 20px margins on a phone and 32px above. Page heads sit on a hairline; section heads put the title left and its sentence right.
- Pieces: `components/site.tsx` holds PageHead, Figure, SectionHead, Row, Status, Ticket, Field, Note, Chip, Records and StepItem. The quote on the home page and every form sit in a Ticket; a guided run is a vertical stepper beside the card of the current step. On a phone each table row becomes a stacked card.
- Motion: colour and shadow transitions only. With reduced motion every animation and transition is off.
- Pages: home, how it works, who needs it, if it fails, proof; the desk as offers, lend and repos; try it with one page for each guided run.
