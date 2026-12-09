# StorePier theme-data package

A theme-data file changes settings and sections for a theme that is already installed. It does not contain theme code. Theme code is compiled into the Worker and changes only when the site is deployed.

## File

Either:

- a `.json` file with the document below, or
- a `.zip` with `storepier-theme.json` at the root of the zip, or inside one top-level folder (for example `my-theme/storepier-theme.json`).

Make the zip with any zip tool. Do not put the json in a nested folder.

## Limits

- 2 MB per uploaded file.
- 200 KB for the JSON document.
- At most 30 sections.

## Rejected files

A zip that contains any `.astro`, `.js`, `.mjs`, `.ts`, `.css` or `.html` file is rejected. The message is: "This zip contains theme code. Upload a StorePier theme-data file; theme code is installed by a deploy."

Encrypted zips are rejected. Image settings may only name a file that is already in this store's media.

## Fields

- `format`: must be `storepier-theme-data`.
- `formatVersion`: must be `1`.
- `name`: the draft name. The editor stores "{name} (draft)", cut at 60 characters.
- `base`: a bundled theme this store can pick (`sari`, `court` or `bloom`, or the store's current theme when that theme is hidden).
- `settings`: keys from that theme's settings. Colours are `#rrggbb`. Unknown keys are rejected.
- `sections`: a list of `{ "id", "type", "settings" }`. `id` is 1 to 40 letters, digits, `_` or `-`. `type` must be a section the base theme declares (`hero`, `product-grid`, `rich-text`).

## Example

```json
{
  "format": "storepier-theme-data",
  "formatVersion": 1,
  "name": "My theme",
  "base": "sari",
  "settings": {
    "color_brand": "#12352b",
    "color_paper": "#ffffff",
    "font_heading": "bricolage",
    "radius": 10
  },
  "sections": [
    {
      "id": "s1",
      "type": "hero",
      "settings": {
        "eyebrow": "New in",
        "heading": "Welcome",
        "subheading": "A short line under the heading.",
        "button_label": "Shop now",
        "button_href": "/products"
      }
    },
    {
      "id": "s2",
      "type": "product-grid",
      "settings": {
        "eyebrow": "Shop",
        "heading": "Featured products",
        "collection": "",
        "limit": 8
      }
    }
  ]
}
```

Upload the file on Theme. It becomes a draft. Preview it, then publish.
