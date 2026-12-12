import React, { useMemo } from 'react';
import { View } from 'react-native';
import { qrMatrix } from '../logic/qr';

/** Joins neighbouring squares of the same colour, so a row is a handful of views, not dozens. */
function runs(row: boolean[]): Array<[boolean, number]> {
  const out: Array<[boolean, number]> = [];
  for (const d of row) {
    const last = out[out.length - 1];
    if (last && last[0] === d) last[1]++;
    else out.push([d, 1]);
  }
  return out;
}

/** A QR code drawn with plain views, so it works the same on Android, iPhone and in the browser. */
export function QrCode({ text, size = 220, testID }: { text: string; size?: number; testID?: string }) {
  const m = useMemo(() => qrMatrix(text), [text]);
  const quiet = 2;
  const cell = Math.max(1, Math.floor(size / (m.length + quiet * 2)));
  return (
    <View testID={testID} style={{ backgroundColor: '#fff', padding: cell * quiet, alignSelf: 'center' }}>
      {m.map((row, r) => (
        <View key={r} style={{ flexDirection: 'row' }}>
          {runs(row).map(([dark, len], i) => <View key={i} style={{ width: cell * len, height: cell, backgroundColor: dark ? '#000' : '#fff' }} />)}
        </View>
      ))}
    </View>
  );
}
