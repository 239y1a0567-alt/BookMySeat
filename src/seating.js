export function seatLabel(seatIndex, seatsPerRow) {
  const rowIndex = Math.floor(seatIndex / seatsPerRow);
  let rowNumber = rowIndex + 1;
  let rowLabel = "";
  while (rowNumber > 0) {
    rowNumber -= 1;
    rowLabel = String.fromCharCode(65 + (rowNumber % 26)) + rowLabel;
    rowNumber = Math.floor(rowNumber / 26);
  }
  return `${rowLabel}${(seatIndex % seatsPerRow) + 1}`;
}

export function seatIndexFromLabel(label, seatsPerRow, capacity) {
  if (typeof label !== "string") return null;
  const match = /^([A-Z]+)([1-9]\d*)$/.exec(label);
  if (!match) return null;

  let rowNumber = 0;
  for (const character of match[1]) {
    rowNumber = rowNumber * 26 + character.charCodeAt(0) - 64;
  }
  const seatNumber = Number(match[2]);
  if (seatNumber > seatsPerRow) return null;

  const index = (rowNumber - 1) * seatsPerRow + seatNumber - 1;
  return index < capacity && seatLabel(index, seatsPerRow) === label ? index : null;
}
