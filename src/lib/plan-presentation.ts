export const billingChargeNote = "The amount shown is the full charge in Nigerian naira. No extra platform fee is added. Any applicable tax is shown before you pay.";

export function nairaFromKobo(amount: number) {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", minimumFractionDigits: amount % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(amount / 100);
}
