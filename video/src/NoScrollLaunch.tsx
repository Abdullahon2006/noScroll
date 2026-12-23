import React from "react";
import {
  AbsoluteFill,
  Easing,
  Img,
  interpolate,
  staticFile,
  useCurrentFrame,
} from "remotion";
import { loadFont as loadSans } from "@remotion/google-fonts/PlusJakartaSans";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";

const { fontFamily: sansFamily } = loadSans("normal", {
  weights: ["500", "600", "700", "800"],
  subsets: ["latin"],
});

const { fontFamily: monoFamily } = loadMono("normal", {
  weights: ["500", "600", "700"],
  subsets: ["latin"],
});

// Exact palette from ios/NoScroll/Design/Theme.swift
const C = {
  paper: "#F7EFE0",
  paperRaised: "#FDF8EF",
  paperBorder: "#DFD3BD",
  ink: "#141414",
  inkSoft: "#6B665B",
  darkCard: "#0E0D13",
  darkBorder: "#27252E",
  scrolling: "#D4402F",
  scrollingBg: "rgba(212, 64, 47, 0.10)",
  free: "#2E8B57",
  freeBright: "#3FA968",
  freeBg: "rgba(63, 169, 104, 0.12)",
  sleep: "#1E3A5C",
};

export type NoScrollLaunchProps = {
  readonly tagline: string;
  readonly repoUrl: string;
  readonly llmsUrl: string;
};

const clamp = {
  extrapolateLeft: "clamp" as const,
  extrapolateRight: "clamp" as const,
};

const smooth = Easing.bezier(0.22, 1, 0.36, 1);

/**
 * Product-first launch film (600 frames = 20.0s @ 30fps) — zero code, zero jargon.
 *
 *   Beat 1 (Hook):            0 –  86   ("NoScroll — Same apps. No algorithm.")
 *   Beat 2 (Gone vs Kept):   86 – 226   (What NoScroll removes vs what you keep)
 *   Beat 3 (Real App):      226 – 376   (Real iOS capture: docs/img/hero.jpg)
 *   Beat 4 (Trust & Choice):376 – 496   (Your switches, your device, free & open)
 *   Beat 5 (End Card):      496 – 600   (NoScroll — Same apps. No algorithm. + repo)
 */
export const NoScrollLaunch: React.FC<NoScrollLaunchProps> = ({
  tagline,
  repoUrl,
  llmsUrl,
}) => {
  const frame = useCurrentFrame();

  // Persistent top brand bar during Beats 2 – 4
  const headerOpacity =
    frame < 240
      ? interpolate(frame, [80, 96], [0, 1], { ...clamp, easing: smooth })
      : interpolate(frame, [486, 498], [1, 0], { ...clamp, easing: smooth });
  const headerY = interpolate(frame, [80, 96], [-24, 0], {
    ...clamp,
    easing: smooth,
  });

  // Persistent central stage frame during Beats 2 – 4
  const stageOpacity =
    frame < 240
      ? interpolate(frame, [82, 98], [0, 1], { ...clamp, easing: smooth })
      : interpolate(frame, [484, 498], [1, 0], { ...clamp, easing: smooth });
  const stageY =
    frame < 240
      ? interpolate(frame, [82, 98], [38, 0], { ...clamp, easing: smooth })
      : interpolate(frame, [484, 498], [0, -28], { ...clamp, easing: smooth });

  const isDarkStage = frame >= 226 && frame < 376;

  // Smoothly morph stage width to hero.jpg's exact aspect ratio (1376x868 -> 1325x836)
  // during Beat 3 so the image fills the rounded frame edge-to-edge with zero pillarboxes or seams.
  const stageWidth =
    frame < 300
      ? interpolate(frame, [218, 232], [1696, 1325], { ...clamp, easing: smooth })
      : interpolate(frame, [368, 382], [1325, 1696], { ...clamp, easing: smooth });
  const stageLeft = (1920 - stageWidth) / 2;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: C.paper,
        fontFamily: sansFamily,
        color: C.ink,
        overflow: "hidden",
      }}
    >
      {/* Subtle warm-paper dot texture */}
      <AbsoluteFill
        style={{
          backgroundImage:
            "radial-gradient(rgba(20, 20, 20, 0.075) 1.5px, transparent 1.5px)",
          backgroundSize: "32px 32px",
          opacity: 0.5,
        }}
      />

      {/* BEAT 1: HOOK */}
      {frame < 90 && <HookBeat frame={frame} tagline={tagline} />}

      {/* PERSISTENT HEADER BAR (Beats 2 – 4) */}
      {frame >= 78 && frame <= 502 && (
        <div
          style={{
            position: "absolute",
            top: 52,
            left: 112,
            right: 112,
            height: 76,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            opacity: headerOpacity,
            translate: `0px ${headerY}px`,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
            <Img
              src={staticFile("icon-1024.png")}
              style={{
                width: 58,
                height: 58,
                borderRadius: 14,
                boxShadow: "0 6px 18px rgba(20,20,20,0.16)",
              }}
            />
            <span
              style={{
                fontSize: 40,
                fontWeight: 800,
                letterSpacing: "-0.03em",
                color: C.ink,
              }}
            >
              NoScroll
            </span>
          </div>

          <HeaderLabel frame={frame} />
        </div>
      )}

      {/* CENTRAL CONTINUOUS STAGE (Beats 2 – 4) */}
      {frame >= 78 && frame <= 502 && (
        <div
          style={{
            position: "absolute",
            top: 152,
            left: stageLeft,
            width: stageWidth,
            height: 836,
            borderRadius: 30,
            backgroundColor: isDarkStage ? C.darkCard : C.paperRaised,
            border: isDarkStage
              ? `2px solid ${C.darkBorder}`
              : `2px solid ${C.paperBorder}`,
            boxShadow: "0 28px 70px rgba(20, 20, 20, 0.14)",
            overflow: "hidden",
            opacity: stageOpacity,
            translate: `0px ${stageY}px`,
          }}
        >
          {frame >= 80 && frame < 228 && <GoneVsKeptBeat frame={frame} />}
          {frame >= 228 && frame < 376 && <RealAppBeat frame={frame} />}
          {frame >= 376 && frame <= 502 && <TrustAndChoiceBeat frame={frame} />}
        </div>
      )}

      {/* BEAT 5: END CARD */}
      {frame >= 496 && (
        <EndCardBeat
          frame={frame}
          tagline={tagline}
          repoUrl={repoUrl}
          llmsUrl={llmsUrl}
        />
      )}
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ Header Label */

const HeaderLabel: React.FC<{ frame: number }> = ({ frame }) => {
  let text = "";
  let opacity = 0;

  if (frame < 226) {
    text = "Keep what matters. Drop the feed.";
    opacity =
      frame < 216
        ? interpolate(frame, [90, 104], [0, 1], { ...clamp, easing: smooth })
        : interpolate(frame, [216, 224], [1, 0], { ...clamp, easing: smooth });
  } else if (frame < 302) {
    text = "Every block is a switch you own.";
    opacity =
      frame < 292
        ? interpolate(frame, [232, 244], [0, 1], { ...clamp, easing: smooth })
        : interpolate(frame, [292, 300], [1, 0], { ...clamp, easing: smooth });
  } else if (frame < 376) {
    text = "Real Instagram. No Reels tab.";
    opacity =
      frame < 366
        ? interpolate(frame, [306, 318], [0, 1], { ...clamp, easing: smooth })
        : interpolate(frame, [366, 374], [1, 0], { ...clamp, easing: smooth });
  } else {
    text = "Your phone. Your rules.";
    opacity = interpolate(frame, [382, 394], [0, 1], {
      ...clamp,
      easing: smooth,
    });
  }

  return (
    <div
      style={{
        fontSize: 34,
        fontWeight: 700,
        color: C.ink,
        letterSpacing: "-0.02em",
        opacity,
      }}
    >
      {text}
    </div>
  );
};

/* ------------------------------------------------------------------ Beat 1: Hook */

const HookBeat: React.FC<{ frame: number; tagline: string }> = ({
  frame,
  tagline,
}) => {
  const exit = interpolate(frame, [72, 86], [1, 0], { ...clamp, easing: smooth });
  const exitY = interpolate(frame, [72, 86], [0, -44], {
    ...clamp,
    easing: smooth,
  });

  const iconScale = interpolate(frame, [0, 18], [0.84, 1], {
    ...clamp,
    easing: smooth,
  });
  const titleOpacity = interpolate(frame, [4, 20], [0, 1], {
    ...clamp,
    easing: smooth,
  });
  const titleY = interpolate(frame, [4, 20], [28, 0], {
    ...clamp,
    easing: smooth,
  });
  const subOpacity = interpolate(frame, [12, 26], [0, 1], {
    ...clamp,
    easing: smooth,
  });
  const sub2Opacity = interpolate(frame, [20, 34], [0, 1], {
    ...clamp,
    easing: smooth,
  });

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "0 140px",
        opacity: exit,
        translate: `0px ${exitY}px`,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 32,
          opacity: titleOpacity,
          translate: `0px ${titleY}px`,
        }}
      >
        <Img
          src={staticFile("icon-1024.png")}
          style={{
            width: 152,
            height: 152,
            borderRadius: 34,
            scale: `${iconScale}`,
            boxShadow: "0 20px 50px rgba(20, 20, 20, 0.22)",
          }}
        />
        <span
          style={{
            fontSize: 128,
            fontWeight: 800,
            letterSpacing: "-0.04em",
            lineHeight: 1,
            color: C.ink,
          }}
        >
          NoScroll
        </span>
      </div>

      <div
        style={{
          marginTop: 42,
          fontSize: 64,
          fontWeight: 800,
          letterSpacing: "-0.03em",
          color: C.ink,
          textAlign: "center",
          lineHeight: 1.15,
          opacity: subOpacity,
        }}
      >
        {tagline}
      </div>

      <div
        style={{
          marginTop: 22,
          fontSize: 38,
          fontWeight: 600,
          color: C.inkSoft,
          textAlign: "center",
          opacity: sub2Opacity,
        }}
      >
        Use Instagram and YouTube without short-form video.
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ Beat 2: Gone vs Kept */

const GoneVsKeptBeat: React.FC<{ frame: number }> = ({ frame }) => {
  const local = frame - 86;
  const fadeIn = interpolate(local, [0, 14], [0, 1], { ...clamp, easing: smooth });
  const fadeOut = interpolate(frame, [214, 226], [1, 0], {
    ...clamp,
    easing: smooth,
  });

  const removed = [
    { label: "Reels", detail: "Instagram Reels tab & feed" },
    { label: "Shorts", detail: "YouTube Shorts shelf & tab" },
    { label: "Explore", detail: "Endless discovery grids" },
    { label: "Suggested posts", detail: "Algorithmic filler in your feed" },
  ];

  const kept = [
    { label: "Messages & DMs", detail: "Stay in touch with friends" },
    { label: "People you follow", detail: "Posts & channels you chose" },
    { label: "Posting", detail: "Share without getting pulled in" },
    { label: "One video at a time", detail: "Watch a shared reel, no next swipe" },
  ];

  return (
    <AbsoluteFill
      style={{
        padding: "46px 52px",
        display: "flex",
        flexDirection: "row",
        gap: 36,
        opacity: Math.min(fadeIn, fadeOut),
      }}
    >
      {/* Left column: Blocked */}
      <div
        style={{
          flex: 1,
          backgroundColor: C.paper,
          border: `2px solid ${C.paperBorder}`,
          borderRadius: 26,
          padding: "38px 40px",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 28,
          }}
        >
          <span
            style={{
              fontSize: 40,
              fontWeight: 800,
              letterSpacing: "-0.025em",
              color: C.ink,
            }}
          >
            Blocked
          </span>
          <span
            style={{
              padding: "8px 20px",
              borderRadius: 999,
              backgroundColor: C.scrollingBg,
              color: C.scrolling,
              fontSize: 22,
              fontWeight: 700,
            }}
          >
            Blocked by default
          </span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
          {removed.map((item, i) => {
            const start = 12 + i * 14;
            const rowOp = interpolate(local, [start, start + 12], [0, 1], {
              ...clamp,
              easing: smooth,
            });
            const switchProgress = interpolate(
              local,
              [start + 10, start + 22],
              [0, 1],
              { ...clamp, easing: smooth }
            );
            const knobX = interpolate(switchProgress, [0, 1], [4, 42]);

            return (
              <div
                key={item.label}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "20px 24px",
                  borderRadius: 20,
                  backgroundColor: C.paperRaised,
                  border: `1.5px solid ${C.paperBorder}`,
                  opacity: rowOp,
                }}
              >
                <div>
                  <div
                    style={{
                      fontSize: 32,
                      fontWeight: 800,
                      color: C.ink,
                      lineHeight: 1.2,
                    }}
                  >
                    {item.label}
                  </div>
                  <div
                    style={{
                      marginTop: 4,
                      fontSize: 23,
                      fontWeight: 500,
                      color: C.inkSoft,
                    }}
                  >
                    {item.detail}
                  </div>
                </div>

                {/* Native-feeling iOS block switch turning ON */}
                <div
                  style={{
                    width: 82,
                    height: 44,
                    borderRadius: 999,
                    backgroundColor:
                      switchProgress > 0.5 ? C.freeBright : "#D6CEC0",
                    position: "relative",
                    flexShrink: 0,
                  }}
                >
                  <div
                    style={{
                      position: "absolute",
                      top: 4,
                      left: knobX,
                      width: 36,
                      height: 36,
                      borderRadius: "50%",
                      backgroundColor: "#FFFFFF",
                      boxShadow: "0 2px 6px rgba(0,0,0,0.22)",
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right column: Kept */}
      <div
        style={{
          flex: 1,
          backgroundColor: C.paper,
          border: `2px solid ${C.paperBorder}`,
          borderRadius: 26,
          padding: "38px 40px",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 28,
          }}
        >
          <span
            style={{
              fontSize: 40,
              fontWeight: 800,
              letterSpacing: "-0.025em",
              color: C.ink,
            }}
          >
            Still yours
          </span>
          <span
            style={{
              padding: "8px 20px",
              borderRadius: 999,
              backgroundColor: C.freeBg,
              color: C.free,
              fontSize: 22,
              fontWeight: 700,
            }}
          >
            Untouched
          </span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
          {kept.map((item, i) => {
            const start = 28 + i * 14;
            const rowOp = interpolate(local, [start, start + 12], [0, 1], {
              ...clamp,
              easing: smooth,
            });
            const rowY = interpolate(local, [start, start + 14], [18, 0], {
              ...clamp,
              easing: smooth,
            });

            return (
              <div
                key={item.label}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "20px 24px",
                  borderRadius: 20,
                  backgroundColor: C.paperRaised,
                  border: `1.5px solid ${C.paperBorder}`,
                  opacity: rowOp,
                  translate: `0px ${rowY}px`,
                }}
              >
                <div>
                  <div
                    style={{
                      fontSize: 32,
                      fontWeight: 800,
                      color: C.ink,
                      lineHeight: 1.2,
                    }}
                  >
                    {item.label}
                  </div>
                  <div
                    style={{
                      marginTop: 4,
                      fontSize: 23,
                      fontWeight: 500,
                      color: C.inkSoft,
                    }}
                  >
                    {item.detail}
                  </div>
                </div>

                <div
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: "50%",
                    backgroundColor: C.freeBg,
                    color: C.free,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 26,
                    fontWeight: 800,
                    flexShrink: 0,
                  }}
                >
                  ✓
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ Beat 3: Real App */

const RealAppBeat: React.FC<{ frame: number }> = ({ frame }) => {
  const local = frame - 228;
  const fadeIn = interpolate(local, [0, 14], [0, 1], { ...clamp, easing: smooth });
  const fadeOut = interpolate(frame, [364, 376], [1, 0], {
    ...clamp,
    easing: smooth,
  });

  // Edge-to-edge cover inside the aspect-matched 1325x836 frame (zero pillarboxes, zero seams).
  // Gentle zoom stays strictly within overflow bounds so edges never pull inside the rounded border.
  const imgScale = interpolate(local, [0, 72, 144], [1.01, 1.03, 1.05], {
    ...clamp,
    easing: Easing.inOut(Easing.cubic),
  });
  const imgX = interpolate(local, [0, 72, 144], [0, -6, -14], {
    ...clamp,
    easing: Easing.inOut(Easing.cubic),
  });
  const imgY = interpolate(local, [0, 72, 144], [0, -3, -6], {
    ...clamp,
    easing: Easing.inOut(Easing.cubic),
  });

  return (
    <AbsoluteFill
      style={{
        opacity: Math.min(fadeIn, fadeOut),
        backgroundColor: C.darkCard,
      }}
    >
      <div
        style={{
          position: "absolute",
          inset: 0,
          overflow: "hidden",
        }}
      >
        <Img
          src={staticFile("hero.jpg")}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            objectPosition: "center center",
            scale: `${imgScale}`,
            translate: `${imgX}px ${imgY}px`,
          }}
        />
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ Beat 4: Trust & Choice */

const TrustAndChoiceBeat: React.FC<{ frame: number }> = ({ frame }) => {
  const local = frame - 376;
  const fadeIn = interpolate(local, [0, 14], [0, 1], { ...clamp, easing: smooth });

  const pillars = [
    {
      badge: "Your choice",
      badgeBg: C.ink,
      title: "Nothing is forced on.",
      body: "Core blocks start switched on so it works out of the box. Flip any switch off whenever you want.",
    },
    {
      badge: "Your privacy",
      badgeBg: C.sleep,
      title: "Logins stay on your device.",
      body: "No backend, no proxy, no tracking. NoScroll pauses automatically on every sign-in page.",
    },
    {
      badge: "Open forever",
      badgeBg: C.free,
      title: "Free & open source.",
      body: "No subscription, no paywall, no ads. Built for iOS and Android — auditable in public.",
    },
  ];

  return (
    <AbsoluteFill
      style={{
        padding: "56px 56px",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        gap: 36,
        opacity: fadeIn,
      }}
    >
      <div style={{ display: "flex", gap: 32 }}>
        {pillars.map((p, i) => {
          const start = i * 16;
          const cardOp = interpolate(local, [start, start + 16], [0, 1], {
            ...clamp,
            easing: smooth,
          });
          const cardY = interpolate(local, [start, start + 18], [30, 0], {
            ...clamp,
            easing: smooth,
          });

          return (
            <div
              key={p.title}
              style={{
                flex: 1,
                backgroundColor: C.paper,
                border: `2px solid ${C.paperBorder}`,
                borderRadius: 26,
                padding: "42px 36px",
                display: "flex",
                flexDirection: "column",
                opacity: cardOp,
                translate: `0px ${cardY}px`,
              }}
            >
              <div style={{ alignSelf: "flex-start" }}>
                <span
                  style={{
                    display: "inline-block",
                    padding: "9px 20px",
                    borderRadius: 999,
                    backgroundColor: p.badgeBg,
                    color: "#FFFFFF",
                    fontSize: 22,
                    fontWeight: 700,
                  }}
                >
                  {p.badge}
                </span>
              </div>

              <div
                style={{
                  marginTop: 30,
                  fontSize: 40,
                  fontWeight: 800,
                  letterSpacing: "-0.025em",
                  lineHeight: 1.18,
                  color: C.ink,
                }}
              >
                {p.title}
              </div>

              <div
                style={{
                  marginTop: 22,
                  fontSize: 28,
                  fontWeight: 500,
                  lineHeight: 1.48,
                  color: C.inkSoft,
                }}
              >
                {p.body}
              </div>
            </div>
          );
        })}
      </div>

      {/* Bottom strip: honest service availability */}
      <div
        style={{
          padding: "24px 36px",
          borderRadius: 20,
          backgroundColor: C.ink,
          color: C.paperRaised,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          opacity: interpolate(local, [48, 64], [0, 1], {
            ...clamp,
            easing: smooth,
          }),
        }}
      >
        <span style={{ fontSize: 28, fontWeight: 700 }}>
          Instagram &amp; YouTube verified live
        </span>
        <span style={{ fontSize: 25, fontWeight: 500, color: "#CFC6B4" }}>
          Plus TikTok, Facebook, LinkedIn, X, Reddit &amp; Snapchat in beta
        </span>
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ Beat 5: End Card */

const EndCardBeat: React.FC<{
  frame: number;
  tagline: string;
  repoUrl: string;
  llmsUrl: string;
}> = ({ frame, tagline, repoUrl, llmsUrl }) => {
  const local = frame - 496;
  const opacity = interpolate(local, [0, 18], [0, 1], {
    ...clamp,
    easing: smooth,
  });
  const y = interpolate(local, [0, 20], [28, 0], { ...clamp, easing: smooth });
  const cardOp = interpolate(local, [10, 24], [0, 1], {
    ...clamp,
    easing: smooth,
  });
  const cardY = interpolate(local, [10, 24], [22, 0], {
    ...clamp,
    easing: smooth,
  });

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "0 130px",
        opacity,
        translate: `0px ${y}px`,
      }}
    >
      {/* Brand mark + title */}
      <div style={{ display: "flex", alignItems: "center", gap: 26 }}>
        <Img
          src={staticFile("icon-1024.png")}
          style={{
            width: 112,
            height: 112,
            borderRadius: 26,
            boxShadow: "0 16px 40px rgba(20, 20, 20, 0.2)",
          }}
        />
        <span
          style={{
            fontSize: 98,
            fontWeight: 800,
            letterSpacing: "-0.04em",
            lineHeight: 1,
            color: C.ink,
          }}
        >
          NoScroll
        </span>
      </div>

      <div
        style={{
          marginTop: 26,
          fontSize: 44,
          fontWeight: 700,
          letterSpacing: "-0.02em",
          color: C.inkSoft,
        }}
      >
        {tagline}
      </div>

      {/* Stylish AI agent setup prompt card */}
      <div
        style={{
          marginTop: 44,
          width: 1580,
          opacity: cardOp,
          translate: `0px ${cardY}px`,
        }}
      >
        {/* Active AI agent tab bar + Copy pill */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 14,
            padding: "0 6px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 10,
                padding: "10px 24px",
                borderRadius: 999,
                backgroundColor: C.ink,
                color: C.paperRaised,
                fontSize: 24,
                fontWeight: 700,
                boxShadow: "0 6px 18px rgba(20, 20, 20, 0.14)",
              }}
            >
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: "50%",
                  backgroundColor: C.freeBright,
                }}
              />
              AI agent
            </span>
            <span
              style={{
                fontSize: 24,
                fontWeight: 600,
                color: C.inkSoft,
              }}
            >
              Paste into Claude Code, Codex, or Cursor
            </span>
          </div>

          <span
            style={{
              padding: "9px 24px",
              borderRadius: 999,
              backgroundColor: C.paperRaised,
              border: `2px solid ${C.paperBorder}`,
              color: C.ink,
              fontSize: 23,
              fontWeight: 700,
            }}
          >
            Copy
          </span>
        </div>

        {/* Full-width prompt box so URL fits cleanly on one line at large legible size */}
        <div
          style={{
            backgroundColor: C.darkCard,
            border: `2px solid ${C.darkBorder}`,
            borderRadius: 24,
            padding: "36px 44px",
            boxShadow: "0 22px 54px rgba(20, 20, 20, 0.18)",
          }}
        >
          <div
            style={{
              fontFamily: monoFamily,
              fontSize: 29,
              fontWeight: 600,
              lineHeight: 1.6,
              color: "#F5F2EB",
            }}
          >
            <div style={{ whiteSpace: "nowrap" }}>
              <span style={{ color: C.freeBright, marginRight: 14 }}>&gt;</span>
              <span>Read </span>
              <span style={{ color: "#9CCFD8" }}>{llmsUrl}</span>
            </div>
            <div style={{ paddingLeft: 34 }}>and set up NoScroll.</div>
          </div>
        </div>
      </div>

      {/* Repo + licence footer */}
      <div
        style={{
          marginTop: 34,
          fontSize: 28,
          fontWeight: 600,
          color: C.inkSoft,
          opacity: cardOp,
        }}
      >
        <span style={{ color: C.ink, fontWeight: 700 }}>{repoUrl}</span>
        <span> · Free · Open source · No paywall</span>
      </div>
    </AbsoluteFill>
  );
};
