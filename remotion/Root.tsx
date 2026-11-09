import {Composition} from 'remotion';
import {OVERLAY_FPS} from './constants';
import {OverlayVideo} from './Overlay';

export const RemotionRoot = () => {
  return (
    <Composition
      id="SeoulSwing"
      component={OverlayVideo}
      durationInFrames={1800}
      calculateMetadata={({props}) => {
        return {
          durationInFrames:
            typeof props.durationInFrames === 'number' && props.durationInFrames > 0
              ? props.durationInFrames
              : 1800,
        };
      }}
      fps={OVERLAY_FPS}
      width={1080}
      height={1920}
      defaultProps={{
        videoSrc: '/cafe/cafe-3.mp4',
        heroTitle: 'Seoul',
        heroSubtitle: '강남역 5분 거리, 유럽이 펼쳐진다',
        infoSubtitles: [
          {start: 0, end: 1, text: '서울 강남역 인근'},
          {start: 1, end: 2, text: '하류식당입니다'},
        ],
        durationInFrames: 1800,
      }}
    />
  );
};
