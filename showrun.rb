cask "showrun" do
  arch arm: "arm64", intel: "x64"

  version "__VERSION__"
  sha256 arm:   "__SHA_ARM__",
         intel: "__SHA_INTEL__"

  url "https://github.com/1mos-droid/showrun/releases/download/v#{version}/Showrun-#{arch}.dmg"
  name "Showrun"
  desc "Screen recorder and editor with auto-zoom, cursor effects and agent control"
  homepage "https://github.com/1mos-droid/showrun"

  livecheck do
    url :url
    strategy :github_latest
  end

  app "Showrun.app"

  zap trash: [
    "~/Library/Application Support/Showrun",
    "~/Library/Preferences/dev.showrun.app.plist",
    "~/Library/Saved Application State/dev.showrun.app.savedState",
  ]
end
