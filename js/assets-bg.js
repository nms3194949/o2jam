"use strict";
/* Mania 1.2 default skin backgrounds (Playing_BG1–12), remade 16:9 HD 1920×1080. They used to be
   inlined here as data URIs (1.6 MB that every visit had to download and
   decode, all 12 at once). Now they are plain JPEG files in img/bg/: the
   page loads only the background in use (skinBgImg in render.js) and the
   settings thumbnails load lazily when that panel is opened. The ?v= on
   these files changes only if the pictures themselves change. */
const BG_DATA = Array.from({ length: 12 }, (_, i) => "img/bg/" + String(i + 1).padStart(2, "0") + ".jpg?v=3");
/* tall versions for portrait / half-width windows (see skinBgFit in render.js) */
const BG_TALL_DATA = Array.from({ length: 12 }, (_, i) => "img/bg/tall/" + String(i + 1).padStart(2, "0") + ".jpg?v=1");
