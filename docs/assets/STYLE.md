# One look for all pictures

English | [简体中文](STYLE.zh-CN.md)

This page is for whoever adds or changes a picture in the README, the wiki or a tutorial. Its values are not written down a second time here: the colors come from `web/type.css`, the signs from `web/icons.js`, the measures of a plate from `tools/pictures/plates.mjs`. The samples are drawn from those files, so a change on the board reaches the pictures with the next run.

A picture shows the thing itself: a window of the board as it is, or a process with what is handed over in it. It says one sentence, and that sentence is its title. A picture that the text beside it doesn't need goes.

## Colors and letters

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/style-colors-en-dark.svg">
  <img src="diagrams/style-colors-en-light.svg" alt="Six colors with their values and meanings, and five sizes of letters from 13 to 30 px." width="100%">
</picture>

Blue, gold, orange and red mean the same in every picture, and a sign says it again by its shape. Everything else is ink. Green and violet don't occur. The letters are those of the board, Funnel Sans beside the Chinese font of the reader's system, with Source Code for commands. Nothing is smaller than 13 px.

## Lines and signs

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/style-signs-en-dark.svg">
  <img src="diagrams/style-signs-en-light.svg" alt="A task goes from left to right through six signs: waiting, ready, in progress, in test, landing, done. A test that fails leads back, a message is handed over, a dotted line is time without work." width="100%">
</picture>

The usual way runs level from left to right; what comes back runs above or below it. A line bends round, crosses no word and no other line, and ends exactly at the thing it means. It has a head only where something is handed over. A dotted line is time in which nobody works. A state is shown by the sign it has on the board, an agent by a small planet. A shaded area is a place, such as a machine or a zone, never a box for the sake of order.

A diagram is 880 px wide and has a ground of its own, so that it can be read on any page. It names real things: a message with its number, a command, a time. Its title and description are for people who can't see it.

## Plates

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/style-plate-en-dark.svg">
  <img src="diagrams/style-plate-en-light.svg" alt="Three windows form one rectangle: a wide one above, two of different width below. The plate is 960 px wide and written with 2400 dots; 12 px of transparent edge hold the shadow, 16 px lie between the windows, their corners are 14 px round." width="100%">
</picture>

A plate joins several windows of one board, taken at the same moment, to one closed outline on a transparent ground. The windows are real: nothing is painted into them, and they are neither scaled nor cut to size. The first shows where one is; the others may leave out the navigation, and a head that stands beside them already. Where a page goes on below the edge of its window, the last lines fade; the program refuses a plate in which an edge cuts through words. There are no arrows, no words and no drawn devices around the windows. A sky and a terminal are dark on every page; every plate but the sky exists light and dark. No plate is larger than 500 KB.

## Steps of a tutorial

After a step, a tutorial shows what one has before him then: a part of one window, in the frame of a plate and as wide as on the page, so that its words are as large. Which part belongs to which step stands in `steps` of `tools/pictures/plates.mjs`. Where a tutorial follows `swarm demo`, its steps show that board, because the reader has it open. The words of that story stand in `surface/story.en.mjs` and `story.zh.mjs`.

## The mark

The O is never drawn for a picture. It is the file of the Orbit brand, unchanged: `web/mark.svg`, champagne gold on a transparent ground, the same on light and dark. It never stands on a tile and gets no other weight, color, frame or shadow. [The manifest](brand/manifest.json) keeps the digests, and a test compares them.

## The story

All plates tell the same Tuesday, 15 December 2026, ten past three: a swarm makes a map that takes everybody from the ferry into town, also on wheels and without a network. Pilot leads it; Ada, Ben and Cora look after the map, the ferry times and the app. The piers are called Bay and Cove. Everything in it is made up. The words stand in `tools/pictures/harbour.en.mjs` and `harbour.zh.mjs` under the same names, what happens in `harbour.mjs`; a Chinese plate speaks Chinese throughout.

## Take them again

```sh
node tools/pictures/take.mjs             # every plate and step
node tools/pictures/take.mjs zh dark way # one of them
node tools/pictures/take.mjs social      # the picture for links, social-en.jpg and social-zh.jpg
node tools/pictures/draw.mjs             # every diagram
```

The first command plays the story on a board of its own, photographs the windows with Chrome and takes a minute or two. The steps are taken along, or one by one by their name. The files are called `plates/NAME-LANGUAGE-GROUND.webp`, `steps/NAME-LANGUAGE-GROUND.webp` and `diagrams/NAME-LANGUAGE-GROUND.svg`, with `en` or `zh` and `light` or `dark`.
