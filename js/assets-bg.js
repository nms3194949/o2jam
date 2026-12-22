"use strict";
/* Mania 1.2 default skin backgrounds (Playing_BG1–12), remade in HD as
   plain JPEG files. Only the picture in use is loaded (skinBgImg in
   render.js); the settings thumbnails (img/bg/thumb/) load when that panel
   is opened. Raise the ?v= here by hand when the pictures change.
   wide: 1920×1080, scene extended to the left/right */
const BG_DATA = Array.from({ length: 12 }, (_, i) => "img/bg/" + String(i + 1).padStart(2, "0") + ".jpg?v=3");
/* tall: 1292×2880, scene extended up/down, for portrait / half-width windows
   (skinBgFit in render.js chooses) */
const BG_TALL_DATA = Array.from({ length: 12 }, (_, i) => "img/bg/tall/" + String(i + 1).padStart(2, "0") + ".jpg?v=1");
