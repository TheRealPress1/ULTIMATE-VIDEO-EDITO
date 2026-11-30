import { LowerThird } from "../components/lower-third";
import { mediaGridSlots } from "../components/media-grid";
import { colors } from "../components/tokens";

// Use 1920×1080, 1080×1920, or 1080×1080.
const WIDTH = 1920;
const HEIGHT = 1080;
const PHASE = 3;
const DURATION = PHASE * 4;

// Full frame, then two-up, four-up, and full frame again. Every clip is its
// own element on a track per source, so each one can be edited by hand.
const [full] = mediaGridSlots(WIDTH, HEIGHT, 1);
const [twoFirst, twoSecond] = mediaGridSlots(WIDTH, HEIGHT, 2);
const [fourFirst, fourSecond, fourThird, fourFourth] = mediaGridSlots(WIDTH, HEIGHT, 4);

const inputs = {
  primaryVideoSrc: "",
  secondaryVideoSrc: "",
  detailVideoSrc: "",
  fourthVideoSrc: "",
  name: "",
  detail: "",
};

function requireInput(value: string, name: string) {
  if (!value.trim()) {
    throw new Error(`Set inputs.${name} before mounting product-tour.tsx.`);
  }

  return value;
}

export default function ProductTour() {
  const primary = requireInput(inputs.primaryVideoSrc, "primaryVideoSrc");
  const secondary = requireInput(inputs.secondaryVideoSrc, "secondaryVideoSrc");
  const detailVideo = requireInput(inputs.detailVideoSrc, "detailVideoSrc");
  const fourth = requireInput(inputs.fourthVideoSrc, "fourthVideoSrc");
  const name = requireInput(inputs.name, "name");
  const detail = requireInput(inputs.detail, "detail");

  return (
    <scene
      id="product-tour"
      name="Product tour"
      width={WIDTH}
      height={HEIGHT}
      fill={colors.background}
    >
      <sequence id="primary-track" name="V1 Primary">
        <video
          id="primary-full"
          name="Primary product view"
          src={primary}
          start={0}
          end={PHASE}
          sourceIn={0}
          x={full.x}
          y={full.y}
          width={full.width}
          height={full.height}
          cornerRadius={full.cornerRadius}
          objectFit="contain"
        />
        <video
          id="primary-two-up"
          name="Primary product view"
          src={primary}
          start={PHASE}
          end={PHASE * 2}
          sourceIn={PHASE}
          x={twoFirst.x}
          y={twoFirst.y}
          width={twoFirst.width}
          height={twoFirst.height}
          cornerRadius={twoFirst.cornerRadius}
          objectFit="contain"
        />
        <video
          id="primary-four-up"
          name="Primary product detail"
          src={primary}
          start={PHASE * 2}
          end={PHASE * 3}
          sourceIn={PHASE * 2}
          x={fourFirst.x}
          y={fourFirst.y}
          width={fourFirst.width}
          height={fourFirst.height}
          cornerRadius={fourFirst.cornerRadius}
          objectFit="contain"
        />
        <video
          id="primary-final"
          name="Primary product view"
          src={primary}
          start={PHASE * 3}
          end={DURATION}
          sourceIn={PHASE * 3}
          x={full.x}
          y={full.y}
          width={full.width}
          height={full.height}
          cornerRadius={full.cornerRadius}
          objectFit="contain"
        />
      </sequence>

      <sequence id="secondary-track" name="V2 Secondary">
        <video
          id="secondary-two-up"
          name="Secondary product view"
          src={secondary}
          start={PHASE}
          end={PHASE * 2}
          sourceIn={0}
          x={twoSecond.x}
          y={twoSecond.y}
          width={twoSecond.width}
          height={twoSecond.height}
          cornerRadius={twoSecond.cornerRadius}
          objectFit="contain"
          muted
        />
        <video
          id="secondary-four-up"
          name="Secondary product detail"
          src={secondary}
          start={PHASE * 2}
          end={PHASE * 3}
          sourceIn={0}
          x={fourSecond.x}
          y={fourSecond.y}
          width={fourSecond.width}
          height={fourSecond.height}
          cornerRadius={fourSecond.cornerRadius}
          objectFit="contain"
          muted
        />
      </sequence>

      <sequence id="third-track" name="V3 Third detail">
        <video
          id="third-four-up"
          name="Third product detail"
          src={detailVideo}
          start={PHASE * 2}
          end={PHASE * 3}
          sourceIn={0}
          x={fourThird.x}
          y={fourThird.y}
          width={fourThird.width}
          height={fourThird.height}
          cornerRadius={fourThird.cornerRadius}
          objectFit="contain"
          muted
        />
      </sequence>

      <sequence id="fourth-track" name="V4 Fourth detail">
        <video
          id="fourth-four-up"
          name="Fourth product detail"
          src={fourth}
          start={PHASE * 2}
          end={PHASE * 3}
          sourceIn={0}
          x={fourFourth.x}
          y={fourFourth.y}
          width={fourFourth.width}
          height={fourFourth.height}
          cornerRadius={fourFourth.cornerRadius}
          objectFit="contain"
          muted
        />
      </sequence>

      <LowerThird
        width={WIDTH}
        height={HEIGHT}
        start={PHASE * 3}
        end={DURATION}
        name={name}
        detail={detail}
      />
    </scene>
  );
}
