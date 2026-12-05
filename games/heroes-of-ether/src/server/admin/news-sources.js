"use strict";
const layout = require("../../../public/shared/news-layout");
let releases;

function sources(events, at) {
  if (!releases) {
    const { KillexRelease, KillexReleaseArchive } = require("../../../public/shared/release-notes");
    releases = [KillexRelease, ...KillexReleaseArchive];
  }
  return layout.sources(releases, events?.publicView(at), events?.publicScheduled(at));
}

module.exports = { sources };
