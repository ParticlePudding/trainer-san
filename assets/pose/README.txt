カメラで数える機能（姿勢の検出）のモデルを置くフォルダです。

ここに pose_landmarker_lite.task（または pose_landmarker_full.task）を置くと、
「📷 カメラで数える」を押したとき、ネットにつながずにこのファイルを使います。
置いていないときは、最初の 1 回だけ、読み込んでよいかをたずねます。

入手先（Google の公式ドキュメント「Pose Landmarker」の Models の欄が案内している場所）
  軽い版（約 5.8MB）: https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Lite/resolve/main/pose_landmarker_lite.task
  標準版            : https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Full/resolve/main/pose_landmarker_full.task
ライセンス: Apache License 2.0（BlazePose GHUM 3D。配布ページのモデルカードを参照）

両方あるときは full を使います。
