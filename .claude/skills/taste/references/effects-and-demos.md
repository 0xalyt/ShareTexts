# Effects, demos and pitches

## Burn is the bar

The reference for any effect design is **Burn**: a delete button that catches fire. The page is drawn into a canvas at exactly the screen's resolution, the fire samples it pixel for pixel, ash and sparks lift off where the paper lets go, the cursor fans the flames, and because every particle's flight is a function of the clock, restoring is the fire run backwards. It went viral.

Its principles, for every new effect:

1. **Build on a familiar, small UI moment** (a delete button, a send, a save).
2. **The material obeys real physics** — it burns, crumples, melts, drains.
3. **The real page feeds the effect.** Sample the actual UI, don't paint a fake.
4. **A real page sits underneath.**
5. **The dummy UI is minimal.** Centred text and one button let the effect carry it. A Cloudflare-style dashboard with tiles, sidebar and tables around it read as "proper slop".
6. **The sequence runs both ways.**

## Effects need a real moment

Put an effect inside a common product flow whose behaviour justifies it — setting up a workspace, setting up an agent, generating something — because those really take that long. Never a standalone experiment with a jokey end screen ("Here you go / Fifteen seconds. We tried to make them nice." felt "not very sensible").

Ask: what real task would take as long as this effect runs? Build the before and after pages around that task, with plain copy.

## Stylised over realistic

Stop short of photoreal. A soft ember, blue/pink bloom and glittering ash beat realistic cut-out flames. Glowy effects are allowed *when light is the subject*; never as decoration on UI.

## Demos wait and stay realistic

- Flows start when the user acts, with a real input they can type into. No auto-start timers.
- Anything that belongs to the run stays hidden until it starts.
- Show only what the real product would show. Agents don't render what they built directly in chat; don't fake that.
- No controls a real system couldn't have. Model the real pipeline, including failures. Make it "accurate asf".
- Data views are the exception: they open on the result (see [layout.md](layout.md#lead-with-the-result)).

## No drawn hands

No illustrated hands, arms or wrists around a design. Let the object respond to the pointer itself (detents, lean, glow). If a hand seems needed, ask and offer a non-illustrated alternative.

## Original, not derivative

When given a reference, keep the technique asked for (dithering, particles, refraction) and change the core metaphor, structure and chrome. Say what's different. A snowy reskin of a mossy file browser "looks so much like the reference attached, and lacks originality".

## Variants live in the same component

"Themes" or "variants" of a design are a switch inside that design with the same structure and taste, not new designs with new metaphors.

## Mix styles freely across a set

The constant is the thinking (data at the point of interaction), not one material. Across a set of components, give each the material its concept suits: liquid glass, photo-backed cards, dot-matrix, an editorial serif. Graphite ink stays the default for plain controls.

## Pitching ideas

For a design audience on social: a pitch reads in about three seconds with the sound off, by making one verb or old medium literal (a conversation crumpled into a paper ball; a delete button that burns). Not technical, not a sequel to a past hit. Dummy content stays human.

## Respect the user's edits

Before rewriting a design file, diff it against git HEAD and keep the user's hand edits (labels, order, removed hints, removed icons). Apply a reference only where the user pointed; praised parts are locked. Copy the current file to a scratch location before any rewrite.
