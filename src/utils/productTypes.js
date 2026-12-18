/*
 * Deal products that are day passes (16 Dec b): single passes, half days, hour passes and the package.
 * Reports, the dashboard, loyalty and the Xero account type treat them all as day passes (40054).
 */
export const DAY_PASS_PRODUCT_TYPES = ["day_pass", "day_pass_package", "half_day_pass", "hour_pass"];
/** A visit on the day (not the package): counted with single day passes in reports. */
export const SINGLE_PASS_PRODUCT_TYPES = ["day_pass", "half_day_pass", "hour_pass"];
export const isDayPassProduct = (type) => DAY_PASS_PRODUCT_TYPES.includes(type);
