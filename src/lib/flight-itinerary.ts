/** Form data is validated again by the typed posting service. Empty itineraries stay absent. */
export function flightItineraryPayload(form: FormData, prefix: string) {
  const keys = form.getAll(`${prefix}key`);
  if (!keys.length) return undefined;
  return keys.map(key => {
    const text = (field: string) => String(form.get(`${prefix}${key}_${field}`) || "").trim();
    return { flightNumber: text("number"), from: text("from"), to: text("to"), departureAt: `${text("departure")}Z`, arrivalAt: `${text("arrival")}Z` };
  });
}
