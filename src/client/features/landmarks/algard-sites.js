// Local centres, dimensions and bearings from OpenStreetMap ways. Heights are
// BLD1 estimates used for floor counts on the repeated residential blocks.
export const algardSites = [
  { id: 'algard-kirke', name: 'Ålgård kirke', model: 'foldedChurch', targetHeight: 11, bearing: 0.69, x: -53382.5, y: -19513.7, z: 95.2, angle: -0.15930, length: 33.5, width: 31.6 },
  { id: 'gamle-kirke', name: 'Ålgård gamle kirke', model: 'timberChurch', bearing: 0.77, x: -53422.8, y: -19443.1, z: 98.0, angle: -1.09876, length: 26.9, width: 13.9 },
  { id: 'algard-stasjon', name: 'Ålgård stasjon', model: 'railway', bearing: 0.78, x: -53367.0, y: -19469.1, z: 94.8, angle: -1.01499, length: 30.3, width: 10.2 },
  { id: 'lokstallen', name: 'Lokstallen', model: 'engineShed', bearing: 0.98, x: -53325.1, y: -19467.0, z: 94.7, angle: -0.81389, length: 39.0, width: 16.1 },
  { id: 'veveriet', elevation: 0.54, name: 'Veveriet', model: 'weavingMill', bearing: -1.02, x: -52911.1, y: -19904.4, z: 105.0, angle: -0.96195, length: 54.9, width: 26.8 },
  { id: 'storahuset', name: 'Storahuset', model: 'townHall', bearing: 1.16, x: -52935.6, y: -19996.1, z: 102.9, angle: 0.24456, length: 34.5, width: 25.8 },
  { id: 'udlahuset', name: 'Udlahuset', model: 'woolStore', bearing: 1.12, x: -53162.0, y: -19723.6, z: 94.9, angle: -0.74613, length: 43.7, width: 23.5 },
  { id: 'spinneriet', name: 'Spinneriet', model: 'spinningMill', bearing: -1.1, x: -53163.4, y: -19656.9, z: 94.9, angle: 0.82262, length: 108.9, width: 35.7 },
  { id: 'outlet', name: 'Norwegian Outlet', model: 'outlet', bearing: 1.16, x: -53193.2, y: -19621.9, z: 94.7, angle: 0.81008, length: 102.0, width: 66.0 },
  { id: 'alti', name: 'Alti Ålgård', model: 'amfi', bearing: 0.9, x: -53369.1, y: -19358.7, z: 93.9, angle: -1.51963, length: 145.9, width: 116.7 },
  { id: 'ole15', name: 'Ole Nielsens vei 15', model: 'tower', bearing: 1.21, x: -53135.5, y: -19587.1, z: 94.4, angle: 0.82354, length: 35.8, width: 27.4 },
  { id: 'aboas', name: 'Ålgård bo- og aktivitetssenter', model: 'care', bearing: 1.21, x: -53315.7, y: -19632.9, z: 101.0, angle: -1.10349, length: 103.5, width: 58.4 },
  { id: 'ole3', name: 'Ole Nielsens vei 3', model: 'riverside', bearing: -1.13, x: -53058.7, y: -19826.0, z: 99.3, angle: 1.12641, length: 31.8, width: 13.7, height: 19 },
  { id: 'ole5a', name: 'Ole Nielsens vei 5A', model: 'riverside', bearing: -1.14, x: -53081.8, y: -19807.0, z: 98.6, angle: 0.89521, length: 27.0, width: 12.4, height: 19 },
  { id: 'ole5b', name: 'Ole Nielsens vei 5B', model: 'riverside', bearing: -1.15, x: -53108.9, y: -19784.3, z: 98.1, angle: 1.06160, length: 25.3, width: 13.5, height: 16 },
  { id: 'ole7', name: 'Ole Nielsens vei 7', model: 'riverside', bearing: -1.14, x: -53132.6, y: -19762.3, z: 98.0, angle: 1.08947, length: 25.2, width: 13.4, height: 13 },
  { id: 'bruneset1', name: 'Bruneset 1–3', model: 'bruneset', bearing: -1.18, x: -53001.6, y: -19575.7, z: 102.5, angle: -1.39930, length: 73.1, width: 18.5 },
  { id: 'bruneset5', name: 'Bruneset 5', model: 'bruneset', bearing: -1.18, x: -53013.0, y: -19506.2, z: 100.1, angle: -1.39302, length: 32.6, width: 20.7 },
  { id: 'bruneset7', name: 'Bruneset 7', model: 'bruneset', bearing: 1.18, x: -53016.2, y: -19466.5, z: 100.3, angle: 1.49977, length: 32.6, width: 20.1 },
  { id: 'bruneset9', name: 'Bruneset 9', model: 'bruneset', bearing: -1.18, x: -53020.2, y: -19424.5, z: 99.4, angle: -1.18142, length: 32.5, width: 20.9 },
  { id: 'algard-skole', name: 'Ålgård skole', model: 'schoolyard', bearing: -1.14, x: -52780.0, y: -20029.1, z: 111.3, angle: -1.40625, length: 128.6, width: 44.1 },
  { id: 'herradshuset', name: 'Herradshuset', model: 'offices', bearing: 1.25, x: -52815.2, y: -19995.1, z: 112.7, angle: -1.37717, length: 73.0, width: 29.3 },
  { id: 'solas', name: 'Solås skole', model: 'solas', bearing: 1.15, x: -52282.6, y: -19095.1, z: 151.7, angle: -1.17663, length: 100.7, width: 62.0 },
  { id: 'gjesdalhallen', name: 'Gjesdalhallen', model: 'sportsHall', bearing: 1.22, x: -52337.6, y: -19133.9, z: 155.5, angle: -1.17873, length: 99.0, width: 41.1 },
  { id: 'algard-stadion', name: 'Nye Ålgård stadion', model: 'stand', bearing: -1.26, x: -52013.1, y: -18909.1, z: 156.9, angle: -0.89488, length: 70.4, width: 25.3 },
  { id: 'algardhallen', name: 'Ålgårdhallen', model: 'indoor', bearing: -2.65, x: -51893.2, y: -18899.5, z: 159.2, angle: -0.44751, length: 88.3, width: 46.1 },
  { id: 'jaederhallen', name: 'Jæderhallen', model: 'training', bearing: 1.23, x: -51975.2, y: -18862.1, z: 157.8, angle: -0.37895, length: 72.7, width: 48.6 },
  { id: 'ungdomsskole', name: 'Gjesdal ungdomsskole', model: 'secondary', bearing: -1.23, x: -52173.4, y: -19644.6, z: 138.5, angle: -0.30026, length: 85.1, width: 63.0 },
  { id: 'svommehall', name: 'Ålgård svømmehall', model: 'pool', bearing: -1.23, x: -52100.1, y: -19758.9, z: 127.4, angle: -0.29916, length: 43.7, width: 38.5 },
  { id: 'ridesenter', name: 'Ålgård ridesenter', model: 'stables', bearing: 1.06, x: -53152.0, y: -18635.8, z: 135.0, angle: -0.90066, length: 77.5, width: 27.7 },
  { id: 'kongeparken-arena', name: 'Kongeparken Arena', model: 'arenaHall', elevation: 0.72, bearing: 2.18, x: -53495.9, y: -18519.4, z: 114.3, angle: 0.25278, length: 80.0, width: 63.6 },
  { id: 'kanalhuset', name: 'Kanalhuset', model: 'canal', bearing: -1.22, x: -53219.1, y: -19517.8, z: 93.9, angle: -0.99468, length: 88.6, width: 18.3 },
  { id: 'leskur-ost', name: 'Stasjonen leskur øst', model: 'shelter', distance: 23, targetHeight: 2, bearing: -1.25, x: -53336.6, y: -19438.2, z: 94.1, angle: -1.09288, length: 10.6, width: 5.4 },
  { id: 'leskur-vest', name: 'Stasjonen leskur vest', model: 'shelter', distance: 23, targetHeight: 2, bearing: -1.25, x: -53355.0, y: -19439.3, z: 94.2, angle: -0.44023, length: 9.2, width: 9.1 },
  { id: 'baptistkirke', name: 'Ålgård baptistkirke', model: 'baptist', bearing: -1.07, x: -53232.0, y: -20095.8, z: 117.3, angle: -0.61417, length: 28.1, width: 26.4 },
  { id: 'bedehus', name: 'Ålgård bedehus', model: 'mission', bearing: -1.13, x: -52952.1, y: -20057.6, z: 106.7, angle: 1.03093, length: 33.1, width: 21.1 },
  { id: 'circle-k', name: 'Circle K Ålgård', model: 'petrolStation', bearing: 2.48, x: -53247.0, y: -19207.1, z: 92.8, angle: -0.60547, length: 31.1, width: 21.9 },
  { id: 'route39', name: 'Route 39 – Værtshuset', model: 'restaurant', bearing: -0.94, x: -52612.7, y: -19643.6, z: 111.4, angle: -0.79116, length: 23.9, width: 14.3 },
  { id: 'rema', name: 'REMA 1000 Ålgård', model: 'grocery', bearing: -1.15, x: -52522.4, y: -19718.1, z: 110.5, angle: -0.63200, length: 55.2, width: 24.4 },
  { id: 'algardsheia', name: 'Ålgårdsheia handel', model: 'shops', bearing: -1.28, x: -52774.5, y: -19424.7, z: 119.5, angle: -0.73578, length: 148.4, width: 43.8 },
];

// Local timber colours, not individual house surveys. The church hillside
// favours white clapboard and tile, with more slate in the newer streets.
const clapboard = [
  [238,235,222], [225,223,207], [234,228,211], [197,195,180],
  [159,158,144], [151,55,38], [184,124,65], [87,95,98],
];
const tile = [[139,61,36],[165,75,43],[107,47,32],[123,54,34]];
const slate = [[54,58,61],[43,47,53],[73,78,80],[39,43,46]];
const finishes = clapboard.map(wall=>[...tile,...slate].map(roof=>({wall,roof})));

export function algardTimber(x,y,length,width,height,hash) {
  if (length<=7 || length>=28 || width>=18 || height>10 ||
      ((x+53000)/1420)**2+((y+19400)/970)**2>=1) return;
  const oldTown=x < -53100 && y < -19200;
  const wall=(hash>>>8)&7;
  const roof=(hash>>>17)&3;
  const clay=(hash&7)<(oldTown ? 5 : 2);
  return finishes[wall][roof+(clay ? 0 : 4)];
}
