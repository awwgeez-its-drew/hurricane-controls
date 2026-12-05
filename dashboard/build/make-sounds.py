#!/usr/bin/env python3
"""Synthesise the bundled notification sounds into dashboard/sounds/*.wav.

Original tones generated from scratch (sine/triangle partials with envelopes), so there is
nothing to license. Run from anywhere:  python3 dashboard/build/make-sounds.py
Needs numpy. The .wav files are committed; CI does not run this.
"""
import os
import wave
import numpy as np

SR = 44100
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'sounds')


def t(d):
    return np.arange(int(SR * d)) / SR


def env(n, attack=0.01, release=0.08):
    e = np.ones(n)
    a, r = int(SR * attack), int(SR * release)
    e[:a] = np.linspace(0, 1, a)
    e[-r:] = np.minimum(e[-r:], np.linspace(1, 0, r))
    return e


def tone(freq, d, partials=((1, 1.0),), decay=None):
    x = t(d)
    f = np.broadcast_to(freq, x.shape) if np.ndim(freq) else freq
    phase = 2 * np.pi * np.cumsum(f * np.ones_like(x)) / SR
    y = sum(a * np.sin(h * phase) for h, a in partials)
    y = y * env(len(x))
    if decay:
        y = y * np.exp(-x * decay)
    return y


def seq(*parts, gap=0.0):
    pad = np.zeros(int(SR * gap))
    out = []
    for p in parts:
        out += [p, pad]
    return np.concatenate(out)


def save(name, y):
    y = y / max(1e-9, np.max(np.abs(y))) * 0.8          # peak at -2 dBFS, never clips
    data = (y * 32767).astype('<i2').tobytes()
    with wave.open(os.path.join(OUT, name), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(data)
    print(name, round(len(y) / SR, 2), 's', len(data) // 1024, 'KB')


os.makedirs(OUT, exist_ok=True)

# siren: one rising-and-falling wail, the unmistakable "siren started" sound
x = t(1.4)
sweep = 600 + 320 * (0.5 - 0.5 * np.cos(2 * np.pi * x / 1.4))
save('siren.wav', tone(sweep, 1.4, ((1, 1.0), (2, 0.35), (3, 0.15))))

# alert: three sharp beeps, last one higher (new warning / watch)
b = lambda f: tone(f, 0.16, ((1, 1.0), (3, 0.3), (5, 0.12)))
save('alert.wav', seq(b(880), b(880), b(1175), gap=0.07))

# link: soft rising two-note blip (board back online / offline)
save('link.wav', seq(tone(659.3, 0.18, decay=5), tone(880, 0.3, decay=6), gap=0.02))

# caution: low double pulse (problems)
c = lambda: tone(330, 0.22, ((1, 1.0), (2, 0.5), (3, 0.25)))
save('caution.wav', seq(c(), c(), gap=0.1))

# chime: bell-ish decaying partials (neutral)
save('chime.wav', tone(1318.5, 1.1, ((1, 1.0), (2.76, 0.4), (5.4, 0.15)), decay=3.2))
