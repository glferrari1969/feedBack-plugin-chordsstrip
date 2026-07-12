# FeedBack Plugin: Chords Strip

Chords Strip is a plugin for [FeedBack](https://github.com/got-feedback/feedBack) that displays upcoming chord diagrams in a compact overlay while a song is playing.

## Screenshot

![Chords Strip running in FeedBack](assets/screenshot.jpg)

## Features

- **Live chord strip** — shows the current and upcoming chord shapes along a time-based strip
- **Chord diagrams** — renders frets, fingers, open and muted strings, and barre hints
- **Arrangement aware** — follows the active tuning, string count, inversion, and difficulty-filtered chords
- **Main player and split screen** — supports the standard player and individual split-screen panels
- **Toggle on/off** — provides a Chords control in the FeedBack player plugin controls
- **Persistent preference** — remembers whether the overlay is enabled

## Installation

```bash
cd /path/to/feedBack/plugins
git clone https://github.com/glferrari1969/feedBack-plugin-chordsstrip.git chordsstrip
docker compose restart
```

A "Chords" button appears in the player plugin controls when a song is available.

## How It Works

The plugin reads filtered chord events and chord templates through FeedBack's public highway API. It uses its own canvas and animation loop, so it remains independent of the selected highway renderer. The overlay is removed and its animation is stopped when disabled.

## License

Released under the [MIT License](LICENSE).

## Author

Developed and maintained by **glferrari**.
