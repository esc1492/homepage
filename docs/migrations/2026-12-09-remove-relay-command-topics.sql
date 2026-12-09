-- Pi → ESP32 릴레이 명령 토픽(esp32-s3/relay/1/set) 정리
--
-- /set 은 센서 측정값이 아니라 Pi 가 발행하는 명령 토픽입니다.
-- Pi 에 MQTT_IGNORE 규칙을 넣기 전에 수동 테스트로 저장된 행이 남아 있어
-- `mqtt_latest`·누적 카운트에 계속 보입니다. 한 번 실행해 지웁니다.
--
-- /mqtt 페이지도 /set 토픽을 무시하지만, DB 카운트까지 맞추려면 실행하십시오.

delete from public.mqtt_messages
where topic ~ '/relay/[0-9]+/set$';
