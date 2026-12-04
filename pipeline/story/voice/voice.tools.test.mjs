// The dialogue system with the real local tools (Windows speech, Piper,
// whisper.cpp, Rhubarb, FFmpeg). Skipped where a tool is missing. pnpm story:test
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sapiAvailable, sapiVoices } from '../../tts/sapi.mjs';
import { run, tool, toolInfo } from '../tools.mjs';
import { whisperAvailable } from './align.mjs';
import { generateDialogue } from './dialogue.mjs';

const has = (id) => {
  try {
    return Boolean(id === 'voice-libritts' ? toolInfo(id).path : tool(id));
  } catch {
    return false;
  }
};
const ready =
  has('ffmpeg') && has('rhubarb') && has('piper') && has('voice-libritts') && whisperAvailable();

test(
  'a recorded take is aligned word by word, a Windows line keeps its measured timings, both are cached',
  { skip: !ready && 'needs ffmpeg, rhubarb, piper and whisper (scripts/install-story-tools.ps1)' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sf-voice-'));
    try {
      // "Your own recording": made here with Piper so the test needs no microphone.
      const takes = join(dir, 'takes');
      mkdirSync(takes);
      run(
        tool('piper'),
        [
          '--model',
          toolInfo('voice-libritts').path,
          '--speaker',
          '500',
          '--output_file',
          join(takes, 's1.sh1.b1.wav'),
          '--quiet',
        ],
        { input: 'The fireflies are back tonight.\n' },
      );
      const withSapi = sapiAvailable() && sapiVoices().length > 0;
      const sb = {
        characters: [
          { id: 'sam', name: 'Sam', voice: { engine: 'recording', takes, language: 'en-US' } },
          ...(withSapi
            ? [{ id: 'mira', name: 'Mira', voice: { engine: 'sapi', voice: sapiVoices()[0].name } }]
            : []),
        ],
        scenes: [
          {
            shots: [
              {
                beats: [
                  {
                    id: 's1.sh1.b1',
                    kind: 'dialogue',
                    character: 'sam',
                    text: 'The fireflies are back tonight.',
                  },
                  ...(withSapi
                    ? [
                        {
                          id: 's1.sh1.b2',
                          kind: 'dialogue',
                          character: 'mira',
                          text: 'Race you to the lookout, Nova!',
                        },
                      ]
                    : []),
                ],
              },
            ],
          },
        ],
      };
      const cacheDir = join(dir, 'cache');
      const first = await generateDialogue(sb, { cacheDir });
      const sam = first.lines['s1.sh1.b1'];
      assert.equal(sam.engine, 'recording');
      assert.equal(sam.timing, 'aligned', `heard: ${sam.heard}`);
      assert.equal(sam.words.length, 5);
      assert.deepEqual(
        sam.words.map((w) => w.text),
        ['The', 'fireflies', 'are', 'back', 'tonight.'],
      );
      for (let i = 1; i < sam.words.length; i++)
        assert.ok(sam.words[i].start >= sam.words[i - 1].start);
      assert.ok(sam.words.at(-1).end <= sam.speechEnd + 1);
      assert.ok(sam.cues.length > 3, 'mouth cues from Rhubarb');
      assert.ok(Math.abs(sam.speechRmsDb + 20) < 1.5, `levelled to -20 dBFS (${sam.speechRmsDb})`);
      assert.ok(existsSync(sam.file));
      if (withSapi) {
        const mira = first.lines['s1.sh1.b2'];
        assert.equal(mira.timing, 'measured', 'Windows speech reports its own word times');
        assert.equal(mira.words.at(-1).text, 'Nova!');
      }
      // Second run: nothing is made or re-timed.
      const again = await generateDialogue(sb, { cacheDir });
      assert.equal(again.report.generated, 0);
      assert.equal(again.report.retimed, 0);
      assert.equal(again.report.cached, first.report.lines);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
