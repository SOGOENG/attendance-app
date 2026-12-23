(function () {
  "use strict";

  const cutover = "2026-12-21";

  function today() {
    return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
  }

  function managementYear(date) {
    const [year, month, day] = date.split("-").map(Number);
    return year + (month === 12 && day >= 21 ? 1 : 0);
  }

  // Keep the original ledger for dates before the transition.
  function balanceYear(date) {
    if (date < cutover) {
      const [year, month] = date.split("-").map(Number);
      return year - (month < 4 ? 1 : 0);
    }
    return managementYear(date);
  }

  function label(year) {
    return year < 2027
      ? `${year}年度（旧方式）`
      : `${year}管理年（${year - 1}/12/21〜${year}/12/20）`;
  }

  function samePeriod(start, end) {
    return balanceYear(start) === balanceYear(end);
  }

  window.paidLeaveYear = Object.freeze({ today, managementYear, balanceYear, label, samePeriod });
})();
