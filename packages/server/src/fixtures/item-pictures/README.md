Answers of the free picture libraries, recorded on 26 December 2026 with the app's own requests (picture-library.ts)
and cut down to a few results each:

- `commons-tea.json`: Wikimedia Commons, `https://commons.wikimedia.org/w/api.php?action=query&generator=search…`, HTTP 200
- `commons-old-things.json`: the same address, asked for photos of old things: four files whose licence fields all say "Public
  domain", and only one of them is
- `commons-too-busy.json`: the same address when its search is busy: HTTP 200 all the same
- `openverse-copper-pipe.json`: Openverse, `https://api.openverse.org/v1/images/?q=…`, HTTP 200

The shape, the licence fields, the templates and the measures are as they came (in `commons-tea.json` the templates are from a
second request on the same day). The titles, the authors and the addresses of single
pictures are samples of ours, so nobody's name or work is kept here; no picture is kept either: the tests make their
own bytes.
