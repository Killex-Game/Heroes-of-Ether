"use strict";
(() => {
  function input(instant) {
    const d = new Date(instant);
    return new Date(d.getTime() - d.getTimezoneOffset()*60000).toISOString().slice(0,16);
  }
  // Recurring offers persist a date and clock time at the game's fixed daily boundary.
  // Convert only at the form boundary, using the offset on the date being edited.
  function offerInput(date, time) {
    const at = Date.parse((date || new Date().toISOString().slice(0,10)) + "T" + time + ":00+03:00");
    const [localDate,localTime] = input(at).split("T");
    return {date:date ? localDate : "", time:localTime};
  }
  function offerSchedule(date,time) {
    const at = Date.parse((date || input(Date.now()).slice(0,10)) + "T" + time);
    const [day,clock] = new Date(at + 10800000).toISOString().slice(0,16).split("T");
    return {startsOn:date ? day : null, startTime:clock};
  }
  window.KillexLocalClock = {input,offerInput,offerSchedule};
})();