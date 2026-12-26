# Game sounds

Each WAV holds one sample generated with Sound (audiogen), trimmed, filtered and levelled for the game. A cue in [audio.ts](../../src/client/audio.ts) can combine several samples with different gains, playback rates and delays. The mixer places sounds in stereo at playback.

| Folder | Contents |
| --- | --- |
| [interface/](interface/) | Switch contacts and a short card brush |
| [table/](table/) | Dice, token movement, teleport, cards, deed press, register, turn cues and clock |
| [events/](events/) | Construction, mortgages, news, casino, jail, results and missile effects |

## Editing samples

- To replace a sample, overwrite its WAV with **mono 32 kHz 16-bit PCM**. The duration can change. Trim to the playable sound and leave out packing gaps. [engine.wav](events/engine.wav) loops over the whole file, so bake in the loop crossfade.
- To add a sample, save it in the appropriate folder, append the unique filename stem to that group in [banks.ts](banks.ts), and reference the name in [audio.ts](../../src/client/audio.ts). The list controls packing order and TypeScript validates sample references.
- To change a cue's mix or timing, edit only [audio.ts](../../src/client/audio.ts). For example, the victory cue layers [ledger.wav](events/ledger.wav), [xylophone.wav](events/xylophone.wav) and [applause.wav](events/applause.wav).

## Packing and delivery

[The Vite plugin](../../scripts/sound-banks.ts) watches the sources and assembles one WAV per folder in memory during development. It derives offsets and durations from PCM frame counts and adds 10 ms of silence after each sample. Development and production use the same packing code.

`npm run build` emits fingerprinted WAV banks and, when FFmpeg is on the build machine's PATH, lossless FLAC banks. The client falls back to WAV if FFmpeg is unavailable at build time or if the browser cannot load or decode FLAC. No generated banks belong in the source folders.

The title preloads interface sounds, the lobby adds table sounds, and entering a game adds events. Muted and hidden tabs skip preloading until audible again.

## Playback

Menu navigation is silent. Switches, selections and transactions trigger their own tactile feedback. The turn cue uses a card sliding across the table. An extra roll uses two dice in hand.

Board dice sound only on the three landings in the animation. The end of movement adds a soft contact when the game starts resolving the tile. DEV previews use the normal animation speed.

The press is local feedback for a submission. The server confirms the result. Use the transaction log to sound a transfer once across both balances. Purchases wait for the ownership change so completing a region can use the seal. Register cues use the key, drawer and movement of loose change. Only the recipient hears the register bell. Small credits and passive bonuses use the shorter, quieter ring.

All upgrades, including free upgrades and the top floor, use a crane hoist followed by a single pile hammer strike. Leave the drawer out so the construction sound stays clear.

Open the DEV audio tab with `?dev=1` to audition cues. The scene tab can launch a missile to hear the engine follow the flight.
