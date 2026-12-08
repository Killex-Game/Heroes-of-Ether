"use strict";
if (new URLSearchParams(location.search).get("social_launch") === "1") {
  document.querySelector("main a").href = "./?social_launch=1";
}
