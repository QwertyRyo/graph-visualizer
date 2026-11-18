-- Local development only: login users for the two services, with the passwords docker-compose.yml
-- gives them. In production the logins are Cloud SQL IAM users granted the same roles, so no
-- password exists anywhere.
CREATE ROLE judge_api_dev LOGIN PASSWORD 'judge-api-dev' IN ROLE judge_api;
CREATE ROLE judge_worker_dev LOGIN PASSWORD 'judge-worker-dev' IN ROLE judge_worker;
