# Game sounds

The three WAV files contain effects generated with Sound (audiogen), trimmed, filtered and levelled for this game. Each bank is mono, 32 kHz, 16-bit PCM. The mixer places sounds in stereo at playback.

| Bank | Contents |
| --- | --- |
| `interface.wav` | Damped switch contacts and a short card brush |
| `table.wav` | Dice, soft token contacts, cards, deed press, register, turn cues and clock |
| `events.wav` | Construction, mortgages, news, casino, jail, game results and missile effects |

Each entry in [cues.json](cues.json) maps a unique sample name to `[startMs, lengthMs]` in its bank. Leave 10 ms of silence between cuts, outside their lengths. The engine cut loops across its full length with the crossfade baked in.

Adjust gain, playback rate and timing in [audio.ts](../../src/client/audio.ts). Menu navigation is silent. Switches, selections and transactions trigger their own tactile feedback. The turn cue uses a card sliding across the table. An extra roll uses two dice in hand.

The local roll button picks up the dice immediately. Each bounce follows the animation. The end of movement adds a soft contact when the game starts resolving the tile. DEV previews use the normal animation speed.

The press is local feedback for a submission. The server confirms the result. Use the transaction log to sound a transfer once across both balances. Purchases wait for the ownership change so completing a region can use the seal. Register cues use the key, drawer and movement of loose change. Only the recipient hears the register bell. Small credits and passive bonuses use the shorter, quieter ring.

All upgrades, including free upgrades and the top floor, use a crane hoist followed by a single pile hammer strike. Leave the drawer out so the construction sound stays clear.

Open the DEV audio tab with `?dev=1` to audition cues. The scene tab can launch a missile to hear the engine follow the flight.
