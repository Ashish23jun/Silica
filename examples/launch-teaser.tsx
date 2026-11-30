<Timeline fps={25} width={1920} height={1080} background="#101010">
  <Media id="m1" kind="video" file="media/intro.mp4" duration={12} />
  <Media id="m2" kind="audio" file="media/music.mp3" duration={60} />
  <Track id="video">
    <Clip id="c1" media="m1" start={0} end={4} />
    <Clip id="c2" media="m1" start={4} end={8} sourceStart={6} />
  </Track>
  <Track id="titles">
    <Text id="t1" start={0.5} end={3} size={96} color="white">Launch day</Text>
  </Track>
  <Track id="audio">
    <Audio id="a1" media="m2" start={0} end={8} gain={0.6} />
  </Track>
</Timeline>
